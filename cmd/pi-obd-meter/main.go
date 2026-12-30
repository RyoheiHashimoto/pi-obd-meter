// pi-obd-meter はOBD-2対応車向けの車載メーターアプリケーション。
// ELM327経由で ECU からリアルタイムデータを取得し、5インチLCDに表示する。
// 走行距離・メンテナンス状態は Google Sheets (GAS Webhook) に自動送信する。
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"math"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"github.com/hashimoto/pi-obd-meter/internal/can"
	"github.com/hashimoto/pi-obd-meter/internal/obd"
)

var version = "dev"

// recoverSSH は systemd-user-sessions の mask を解除し /run/nologin を削除する。
// (以前の誤った mask 操作でロックアウトされた状態から復旧するためのワンショット)
// 冪等なので毎起動走っても問題ない。
func recoverSSH() {
	_ = os.Remove("/run/nologin")
	_ = exec.Command("systemctl", "unmask", "systemd-user-sessions").Run()
	_ = exec.Command("systemctl", "--no-block", "start", "systemd-user-sessions").Run()
}

// checkWiFi は wlan0 インタフェースにIPアドレスが割り当てられているかを返す
// checkWiFi はネットワークが使える状態かを返す。
//
// 以前は "wlan0" を名前で決め打ちしていた。2026-08 に内蔵WiFiを無効化して
// USB アダプタ (wlan1) に切り替えたところ、wlan0 は存在するが DOWN のままに
// なり、常に false を返すようになった。その結果、起動時の GAS 初回送信が
// 毎回スキップされ、給油の自動検出が送信されずに失われかけた。
//
// インターフェース名に依存せず、ループバック以外で UP かつグローバルな
// IP を持つものが1つでもあれば良しとする。有線に差し替えても動く。
func checkWiFi() bool {
	ifaces, err := net.Interfaces()
	if err != nil {
		return false
	}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			if !ok || ipnet.IP.IsLoopback() || ipnet.IP.IsLinkLocalUnicast() {
				continue
			}
			if ipnet.IP.To4() != nil {
				return true
			}
		}
	}
	return false
}

func main() {
	// SSH ロックアウト復旧 (起動時ワンショット、冪等)
	recoverSSH()

	configPath := flag.String("config", "/etc/pi-obd-meter/config.json", "設定ファイルパス")
	demo := flag.Bool("demo", false, "デモモード（OBDなしでサイン波データ表示）")
	webDir := flag.String("web-dir", "", "Web UI をこのディレクトリから配信する（開発用。既定は埋め込み）")
	flag.Parse()

	cfg := loadConfig(*configPath)
	// 配信元はフラグでしか変えられない。設定ファイルから受け取らない理由は
	// Config.WebStaticDir のコメントを参照。
	cfg.WebStaticDir = *webDir

	fmt.Println("=================================")
	fmt.Printf("  DYデミオ 燃費メーター %s\n", version)
	fmt.Println("=================================")
	slog.Info("設定読み込み完了",
		"can_interface", cfg.CANInterface,
		"serial_port", cfg.SerialPort,
		"engine_displacement_l", cfg.EngineDisplacementL,
		"fuel_tank_l", cfg.FuelTankL,
		"fuel_rate_correction", cfg.FuelRateCorrection,
		"throttle_idle_pct", cfg.ThrottleIdlePct,
		"throttle_max_pct", cfg.ThrottleMaxPct,
		"max_speed_kmh", cfg.MaxSpeedKmh,
		"poll_interval_ms", cfg.PollIntervalMs,
		"local_api_port", cfg.LocalAPIPort,
		"obd_protocol", cfg.OBDProtocol,
	)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	app := newApp(cfg)

	// --- ローカルAPI + Web UI（OBD接続前に起動） ---
	go app.startLocalAPI(ctx)
	slog.Info("ローカルAPI起動", "meter_url", fmt.Sprintf("http://localhost:%d/meter.html", cfg.LocalAPIPort))

	// --- ネットワーク状態の確認 (表示のループから切り離す。wifiMonitor を参照) ---
	go app.wifi.run(ctx, wifiCheckInterval)

	// --- WiFi接続後: GASから状態復元 + メンテナンス初回送信 ---
	go app.initializeFromGAS(ctx)

	// --- OBD読み取り goroutine 起動 ---
	fastIntervalMs := cfg.PollIntervalMs
	if fastIntervalMs <= 0 {
		fastIntervalMs = 150
	}
	obdCh := make(chan OBDEvent, 1)
	if *demo {
		// デモモード: OBD リーダー起動しない (デモジェネレータと競合するため)
		slog.Info("デモモード: OBD リーダー無効化")
	} else if cfg.CANInterface != "" {
		// CAN直結モード（SocketCAN パッシブモニタリング）
		slog.Info("CAN直結モードで起動", "interface", cfg.CANInterface)
		go canReaderLoop(ctx, cfg.CANInterface, fastIntervalMs, obdCh)
	} else {
		// ELM327モード（従来のBluetooth OBD）
		slog.Info("ELM327モードで起動", "port", cfg.SerialPort)
		elm := obd.NewELM327(cfg.SerialPort, cfg.OBDProtocol)
		go obdReaderLoop(ctx, elm, fastIntervalMs, obdCh)
	}

	// --- メインループ ---
	retryTicker := time.NewTicker(5 * time.Minute) // 送信失敗キューのリトライ間隔
	defer retryTicker.Stop()

	maintTicker := time.NewTicker(5 * time.Minute) // GASへのメンテナンス状態送信間隔
	defer maintTicker.Stop()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	slog.Info("データ収集開始")

	// --- メインループ ---

	// デモモード: ブラウザ向けにサイン波データを生成
	if *demo {
		go func() {
			t := 0.0
			ticker := time.NewTicker(50 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					t += 0.05
					speed := 90 + 90*math.Sin(t*0.3)                 // 0 - 180 (full range)
					rpm := 1000 + 6500*math.Max(0, math.Sin(t*0.25)) // 1000 - 7500
					throttle := 50 + 50*math.Sin(t*0.5)              // 0 - 100 (full range)
					gear := 1
					if speed > 100 {
						gear = 4
					} else if speed > 60 {
						gear = 3
					} else if speed > 30 {
						gear = 2
					}
					app.updateRealtimeData(RealtimeData{
						SpeedKmh:       speed,
						RPM:            rpm,
						ThrottlePos:    throttle,
						IntakeMAP:      50 + 50*math.Sin(t*0.35), // 0-100 kPa = -1.0 Bar 〜 0 Bar (full range)
						CoolantTemp:    88,
						FuelEconomy:    8 + 4*math.Sin(t*0.4),
						AvgFuelEconomy: 9.5,
						TripKm:         120.3 + t*0.01,
						Gear:           gear,
						ATRangeStr:     "D",
						TCLocked:       speed > 50,
						OilAlert:       "green",
						OilRemainingKm: 2800,
						OBDConnected:   true,
						WiFiConnected:  true,
					})
				}
			}
		}()
	}

	app.obdProcessingLoop(ctx, cancel, obdCh, fastIntervalMs, cfg, retryTicker, maintTicker, sigCh)
}

// obdProcessingLoop はOBDデータの処理ループ。距離積算・メンテナンス更新・GAS送信を行う。
// SDLモード・ブラウザモード共通で使用する。
// isTTY は標準出力が端末かどうか。起動時に一度だけ判定する。
//
// 進捗表示 (🚗 ... km/h) は \r で同じ行を上書きする前提のため改行を持たない。
// systemd 配下でこれを出すと、journald が後続のログ行までまとめて1つの
// メッセージとして扱う。制御文字を含むメッセージを journalctl は中身を出さずに
// [269B blob data] とだけ表示するため、起動直後のログが読めなくなる。
//
// 実際これで「GASからトリップ復元」が数週間読めず、#118 に
// 「ログが実機に出力されていない」と記録された。出ていたが見えなかった。
var isTTY = func() bool {
	fi, err := os.Stdout.Stat()
	if err != nil {
		return false
	}
	return fi.Mode()&os.ModeCharDevice != 0
}()

func (app *App) obdProcessingLoop(ctx context.Context, cancel context.CancelFunc, obdCh <-chan OBDEvent, fastIntervalMs int, cfg Config, retryTicker, maintTicker *time.Ticker, sigCh <-chan os.Signal) {
	var (
		filters        = newOBDFilters()
		lastCoolant    float64
		lastMAP        float64
		lastFuelEco    float64
		lastFuelRate   float64
		displayFuelEco float64 // 表示用瞬間燃費（ReadFastで毎サイクル更新）
		wifiConnected  bool
		wasConnected   bool
		lastReadAt     time.Time
		sampleCount    int
	)

	for {
		select {
		case ev, ok := <-obdCh:
			if !ok {
				return
			}

			// 再接続検出: フィルターリセット
			if ev.Connected && !wasConnected {
				filters.ResetAll()
				lastCoolant = 0
				lastMAP = 0
				lastFuelEco = 0
				lastFuelRate = 0
			}
			wasConnected = ev.Connected

			if !ev.Connected || ev.Data == nil {
				// OBD未接続: ステータスだけ更新
				wifiConnected = app.wifi.Up()
				oil := app.maintMgr.OilStatus()
				app.updateRealtimeData(RealtimeData{
					OilAlert:       string(oil.Alert),
					OilCurrentKm:   oil.CurrentKm,
					OilRemainingKm: oil.RemainingKm,
					Notification:   app.getNotification(),
					OBDConnected:   false,
					WiFiConnected:  wifiConnected,
					PendingCount:   app.client.QueueSize(),
					SendSending:    app.client.IsSending(),
				})
				continue
			}

			data := ev.Data
			sampleCount++

			// OBD値フィルタリング（ノイズ・スパイク除去）
			// ReadFast は速度+スロットルのみ返すため、RPM/load は IsFull 時のみフィルタリング
			data.SpeedKmh = filters.speed.Update(data.SpeedKmh)
			data.ThrottlePos = filters.throttle.Update(data.ThrottlePos)
			if ev.IsFull {
				data.RPM = filters.rpm.Update(data.RPM)
				data.EngineLoad = filters.load.Update(data.EngineLoad)
				data.CoolantTemp = filters.coolant.Update(data.CoolantTemp)
				if ev.HasMAP {
					data.IntakeMAP = filters.mapKPa.Update(data.IntakeMAP)
				}
			}

			// 実測 dtSec（前回読み取りからの経過時間）
			dtSec := float64(fastIntervalMs) / 1000.0
			if !lastReadAt.IsZero() {
				dtSec = ev.ReadAt.Sub(lastReadAt).Seconds()
			}
			lastReadAt = ev.ReadAt

			if ev.IsFull {
				lastCoolant = data.CoolantTemp
				lastMAP = data.IntakeMAP
				wifiConnected = app.wifi.Up()
				lastFuelEco, lastFuelRate = calcFuelEconomy(data.SpeedKmh, data.RPM, data.EngineLoad, data.MAFAirFlow, ev.HasMAF, data.IntakeMAP, ev.HasMAP, cfg.EngineDisplacementL, cfg.FuelRateCorrection)
				displayFuelEco = lastFuelEco
			} else {
				// ReadFast: 表示用瞬間燃費を速度+スロットル+直近燃料レートから更新
				displayFuelEco = calcDisplayFuelEco(data.SpeedKmh, data.ThrottlePos, lastFuelRate, cfg.ThrottleIdlePct)
			}

			// エンブレ(燃料カット)時は燃料消費ゼロとしてトラッカーに渡す
			trackerFuelRate := lastFuelRate
			if lastFuelEco < 0 {
				trackerFuelRate = 0
			}
			// 距離は距離パルス (CAN 0x420 B1) の計数を優先する。
			// 車速積分は -0.25% の系統誤差があり、走るほどズレが溜まる。
			app.tracker.UpdateWithPulse(data.SpeedKmh, trackerFuelRate, data.PulseDistanceKm, data.PulseValid)

			// 給油の自動検出 (#120)。
			// 走行中はスロッシングで 24〜33ポイント振れるため停車中のみ採る。
			app.refuel.Update(data.ElecB0Pct, data.SpeedKmh < 0.5)
			if ev := app.refuel.Event(); ev != nil && app.noteRefuelDetected(ev) {
				// トリップはこの場で畳む。GAS の応答を待たない。
				//
				// 以前は、GAS が返す trip_correction_km=0 だけがリセットの
				// 経路だった (tracker.go の SetDistance)。送信が通るまで
				// 畳まれないので、通信の遅れがそのまま表示の遅れになる。
				//
				// 2026-09-28 の給油で、検出は起動 3 秒、畳まれたのは 322 秒
				// だった (drive ログの monotonic 列で実測)。**その 319 秒の
				// 中身は特定できていない。** 当該起動の journal はローテートで
				// 消えており、送信失敗もログに出ていなかったため。
				// 送信間隔と再送間隔がどちらも 5 分なので、1 回落とすと次の
				// 機会まで 5 分空く、という筋は通るが裏は取れていない。
				//
				// 原因が何であれ、走行の区切りを通信の成否に賭ける必要はない。
				app.resetTripOnRefuel()

				// 検出した瞬間に送る。定期送信を待つと最大5分かかり、
				// ダイアログが「送信待ち」のまま止まって見える。
				app.sendMaintenanceStatusAsync(ctx)
			}

			// 航続距離に使う燃料残量。使った燃料で減らし、燃料計へはゆっくり寄せる。
			// 停車中の燃料計を直接使うと、スロッシングで停車のたびに 10〜25km 跳ねる。
			burnL := 0.0
			if dtSec > 0 && dtSec <= 10 { // tracker と同じく、長い空白は数えない
				burnL = trackerFuelRate / 3600.0 * dtSec
			}
			app.fuelEst.Update(data.ElecB0Pct, burnL, dtSec, app.refuel.SettledLiters())
			app.addDistance((data.SpeedKmh / 3600.0) * dtSec)

			// 故障コードは始動時に1回読まれる。変化したときだけログに残る。
			app.dtc.Update(data.DTCCodes, data.PendingDTCs)

			oil := app.maintMgr.OilStatus()
			app.updateRealtimeData(RealtimeData{
				SpeedKmh:       data.SpeedKmh,
				RPM:            data.RPM,
				EngineLoad:     data.EngineLoad,
				ThrottlePos:    data.ThrottlePos,
				FuelEconomy:    displayFuelEco,
				FuelRateLH:     lastFuelRate,
				AvgFuelEconomy: app.tracker.AvgFuelEconomy(),
				EngagedGear:    data.EngagedGear,
				ATFTempC:       atfTempOrZero(data),
				ATFValid:       data.HasATF,
				ATFLevel:       atfLevelOrEmpty(data),
				TripKm:         app.tracker.DistanceKm(),
				CoolantTemp:    lastCoolant,
				IntakeMAP:      lastMAP,
				Voltage:        data.Voltage,
				FuelLevel:      data.FuelLevel,
				AmbientTemp:    data.AmbientTemp,
				EngineLoadPct:  data.EngineLoad,
				MAFAirFlow:     data.MAFAirFlow,
				ShortFuelTrim:  data.ShortFuelTrim,
				TimingAdvance:  data.TimingAdvance,
				IntakeAirTemp:  data.IntakeAirTemp,
				O2Voltage:      data.O2Voltage,
				RuntimeSec:     data.RuntimeSec,

				LongFuelTrim:     data.LongFuelTrim,
				FuelSystemStatus: data.FuelSystemStatus,
				FuelSystemStr:    obd.FuelSystemStatusString(data.FuelSystemStatus),
				CatalystTempC:    data.CatalystTempC,
				AbsoluteLoad:     data.AbsoluteLoad,
				MIL:              data.MIL,
				DTCCount:         data.DTCCount,
				Aux22:            aux22Map(data.Aux22),
				WheelFL:          data.WheelFL,
				WheelFR:          data.WheelFR,
				WheelRL:          data.WheelRL,
				WheelRR:          data.WheelRR,
				RangeToEmptyKm:   calcRangeToEmpty(cfg.FuelTankL, app.tracker.AvgFuelEconomy(), app.tracker.DistanceKm(), app.fuelEst.Liters()),
				FuelEstimateL:    app.fuelEst.Liters(),
				Gear:             data.Gear,
				GearRatio:        data.GearRatio,
				ATRange:          data.ATRange,
				ATRangeStr:       can.ATRange(data.ATRange).String(),
				Hold:             data.Hold,
				TCLocked:         data.TCLocked,
				TCCLockPct:       data.TCCLockPct,
				SlipRatio:        data.SlipRatio,
				BrakePedal:       data.BrakePedal,
				RadiatorFan:      data.RadiatorFan,
				ACCompressor:     data.ACCompressor,
				GradeRaw:         data.GradeRaw,
				Shifting:         data.Shifting,
				OdometerCANKm:    data.OdometerCANKm,
				ElecB0Pct:        data.ElecB0Pct,
				ElecB1Raw:        data.ElecB1Raw,
				Refuel:           app.refuelUISnapshot(data.SpeedKmh),
				OilAlert:         string(oil.Alert),
				OilCurrentKm:     oil.CurrentKm,
				OilRemainingKm:   oil.RemainingKm,
				Notification:     app.getNotification(),
				OBDConnected:     true,
				WiFiConnected:    wifiConnected,
				PendingCount:     app.client.QueueSize(),
			})

			if isTTY && sampleCount%30 == 0 {
				fmt.Printf("\r🚗 %3.0f km/h | %4.0f rpm",
					data.SpeedKmh, data.RPM)
			}

		case <-retryTicker.C:
			app.retryPendingAsync(ctx)

		case <-maintTicker.C:
			app.sendMaintenanceStatusAsync(ctx)

		case sig := <-sigCh:
			slog.Info("シグナル受信、シャットダウン開始", "signal", sig)
			// 正常終了を記録する。次回起動で不正終了と数えられないようにする。
			app.health.MarkCleanShutdown()
			cancel() // obdReaderLoop + HTTP サーバーにキャンセルを通知
			done := make(chan struct{})
			go func() {
				app.tracker.SaveState()
				app.maintMgr.SaveState()
				app.fuelEst.Save()
				close(done)
			}()
			select {
			case <-done:
				slog.Info("状態保存完了")
			case <-time.After(5 * time.Second):
				slog.Warn("状態保存タイムアウト（5秒）")
			}
			return
		}
	}
}

// atfTempOrZero は ATF 油温を返す。未取得なら 0 を返す。
//
// 未取得のまま 0 を流すと「0℃」と区別できない。換算後の 0℃ は raw 53 に
// 対応する実在しうる値なので、冬場に本物の低温と紛れる。読む側が判断できる
// よう ATFValid を併せて出す。
func atfTempOrZero(d *obd.OBDData) float64 {
	if !d.HasATF {
		return 0
	}
	return d.ATFTempC
}

// atfAlertOrEmpty は未取得のときに警告を出さない。
func atfLevelOrEmpty(d *obd.OBDData) string {
	if !d.HasATF {
		return ""
	}
	return can.ATFLevel(d.ATFTempC)
}
