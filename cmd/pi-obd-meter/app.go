package main

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"path/filepath"

	"github.com/hashimoto/pi-obd-meter/internal/fuel"
	"github.com/hashimoto/pi-obd-meter/internal/health"
	"github.com/hashimoto/pi-obd-meter/internal/maintenance"
	"github.com/hashimoto/pi-obd-meter/internal/sender"
	"github.com/hashimoto/pi-obd-meter/internal/trip"
)

// oilStatusPayload はGASに送信するメンテナンス状態 (オイル + 燃費精度検証用)
type oilStatusPayload struct {
	OilCurrentKm       float64   `json:"oil_current_km"`
	OilRemainingKm     float64   `json:"oil_remaining_km"`
	OilAlert           string    `json:"oil_alert"`
	TotalKm            float64   `json:"total_km"`
	TripKm             float64   `json:"trip_km"`
	OdometerApplied    bool      `json:"odometer_applied,omitempty"`
	AvgFuelEconomy     float64   `json:"avg_fuel_economy,omitempty"`     // Pi 計算の現在の平均燃費 (km/L)
	FuelRateCorrection float64   `json:"fuel_rate_correction,omitempty"` // 補正係数 (config の値)
	SentAt             time.Time `json:"sent_at"`

	// Pi 本体の健全性 (#124)。電圧降下と不正終了の蓄積を追う。
	PiSoCTempC       float64 `json:"pi_soc_temp_c,omitempty"`
	PiUnderVoltage   bool    `json:"pi_under_voltage,omitempty"`
	PiThrottled      bool    `json:"pi_throttled,omitempty"`
	PiUncleanShutdns int     `json:"pi_unclean_shutdowns,omitempty"`
	PiBootCount      int     `json:"pi_boot_count,omitempty"`
	PiDiskWrittenGB  float64 `json:"pi_disk_written_gb,omitempty"`
	PiHealthAlert    string  `json:"pi_health_alert,omitempty"`

	// 給油の自動検出 (#120)。検出時のみ載せる。
	//
	// 満タン時は燃料センダーが上限に張り付き給油量を出せないため、
	// 量ではなく RefuelDetected を記録の起点にする。量を条件にすると
	// 満タン給油が丸ごと記録されず、トリップのリセットも失われる。
	RefuelDetected bool    `json:"refuel_detected,omitempty"`
	RefuelAmountL  float64 `json:"refuel_amount_l,omitempty"`  // 跳躍量 × fuel.LitersPerPoint
	RefuelDeltaPt  float64 `json:"refuel_delta_pt,omitempty"`  // 燃料残量の跳躍量 (ポイント)
	RefuelFullTank bool    `json:"refuel_full_tank,omitempty"` // 満タンに達したか (燃費検算の可否)
	// 給油ごとの識別子 (fuel.Event.ID)。GAS は同じ ID を 2 回記録しない。
	// GAS が記録した後に応答だけ失われると、Pi は送れていないと判断して
	// 送り直す (2026-11-18、自動更新の再起動で送信が途中で切れた)。
	RefuelEventID string `json:"refuel_event_id,omitempty"`
}

// gasMaintenanceResponse はGASからのメンテナンスレスポンス
type gasMaintenanceResponse struct {
	PendingResets      []string `json:"pending_resets"`
	OdometerCorrection *float64 `json:"odometer_correction"`
	TripCorrectionKm   *float64 `json:"trip_correction_km"`
	TripReset          bool     `json:"trip_reset"`
	// GAS が給油の記録を見送った (重複確認のロックを取れなかった)。
	// Pi は給油イベントを残し、次の送信で送り直す。
	RefuelDeferred bool `json:"refuel_deferred"`
}

// App はアプリケーション全体の状態を管理する
type App struct {
	cfg      Config
	client   *sender.Client
	maintMgr *maintenance.Manager
	tracker  *trip.Tracker
	wsHub    *WSHub
	// 給油の自動検出。起動時の燃料残量の跳躍から給油を判定する (#120)
	refuel *fuel.Detector
	// 航続距離に使う燃料残量の推定。停車時に跳ねないよう、使った燃料で減らす
	fuelEst *fuel.Estimator
	// Pi 本体の健全性。電圧降下と不正終了を記録する (#124)
	health *health.Monitor
	// ネットワークが使えるか。表示のループを待たせないよう別の goroutine で調べる
	wifi *wifiMonitor

	dataMu     sync.RWMutex
	latestData RealtimeData

	notificationMu  sync.RWMutex
	notification    string
	notificationExp time.Time

	totalKmMu    sync.Mutex
	totalKmAccum float64
	odoApplied   bool

	maintSending atomic.Bool
	retrySending atomic.Bool

	// メンテナンス送信を1本ずつにする。
	//
	// 起動時の送信 (initializeFromGAS) と、給油を検出した瞬間の送信
	// (sendMaintenanceStatusAsync) は別のゴルーチンから来る。maintSending は
	// 後者どうしの重なりしか防がないので、両方が同じ給油イベントを読んで
	// 載せ、GAS に給油が 2 行記録されうる (2026-11-18、起動 45 秒と 48 秒に
	// 同じ給油を 2 回送った)。給油イベントは送信が通った時点で消すので、
	// 1本ずつにすれば後の送信には載らない。
	maintSendMu sync.Mutex

	// この走行（電源ON〜OFF）の ATF 油温の最高値 (#178)。
	// 給油をまたいで持ち越す tracker ではなく App に置く。
	// 「油温はどこまで上がってた？」に答えるためのもので、
	// エンジンを切れば忘れてよい。
	atfMaxMu sync.Mutex
	atfMax   float64

	// 給油ダイアログの進み具合 (#120)。検出していなければ nil。
	refuelUIMu sync.Mutex
	refuelUI   *refuelUIState

	// 故障コード。始動時に1回読み、変化したときだけ journal に残す。
	dtc dtcStore

	startedAt time.Time
}

// noteATF はこの走行の ATF 油温の最高値を更新する。
func (app *App) noteATF(c float64) {
	if c <= 0 {
		return
	}
	app.atfMaxMu.Lock()
	if c > app.atfMax {
		app.atfMax = c
	}
	app.atfMaxMu.Unlock()
}

// ATFMaxC はこの走行の ATF 油温の最高値を返す。未取得なら 0。
func (app *App) ATFMaxC() float64 {
	app.atfMaxMu.Lock()
	defer app.atfMaxMu.Unlock()
	return app.atfMax
}

// newApp はアプリケーション状態を初期化する
func newApp(cfg Config) *App {
	oilCfg := maintenance.OilConfig{
		IntervalKm: cfg.OilChange.IntervalKm,
		WarningKm:  cfg.OilChange.WarningKm,
		DangerKm:   cfg.OilChange.DangerKm,
	}
	if oilCfg.IntervalKm <= 0 {
		oilCfg = maintenance.DefaultOilConfig()
	}

	// 状態ファイルはすべてメンテ状態と同じ場所に置く。
	// trip だけ NewTracker の既定値 (/var/lib/pi-obd-meter/trip_state.json) に
	// 頼っていたため、maintenance_path を変えても付いてこなかった (#185)。
	stateDir := filepath.Dir(cfg.MaintenancePath)
	refuelStatePath := filepath.Join(stateDir, "fuel_state.json")
	fuelEstimatePath := filepath.Join(stateDir, "fuel_estimate.json")
	healthStatePath := filepath.Join(stateDir, "health_state.json")
	tripStatePath := filepath.Join(stateDir, "trip_state.json")

	app := &App{
		cfg:       cfg,
		client:    sender.NewClient(cfg.WebhookURL),
		maintMgr:  maintenance.NewManager(cfg.MaintenancePath, oilCfg),
		tracker:   trip.NewTracker(trip.TrackerConfig{StatePath: tripStatePath}),
		refuel:    fuel.NewDetector(refuelStatePath),
		fuelEst:   fuel.NewEstimator(fuelEstimatePath, cfg.FuelTankL),
		health:    health.NewMonitor(healthStatePath),
		wifi:      newWiFiMonitor(checkWiFi).withProbe(tcpProbe(cfg.WebhookURL)),
		startedAt: time.Now(),
	}

	if cfg.WebSocket.Enabled {
		app.wsHub = NewWSHub(cfg.WebSocket, app.getRealtimeData)
	}

	// 累計走行距離の初期化
	app.totalKmAccum = app.maintMgr.TotalKm()
	if app.totalKmAccum == 0 && cfg.InitialOdometerKm > 0 {
		app.totalKmAccum = cfg.InitialOdometerKm
		app.maintMgr.UpdateTotalKm(app.totalKmAccum)
		slog.Info("初期ODO設定", "km", app.totalKmAccum)
	} else {
		slog.Info("累計走行距離復元済み", "km", app.totalKmAccum)
	}

	return app
}

// getNotification は有効期限内の通知を返す（期限切れなら空文字列）
func (app *App) getNotification() string {
	app.notificationMu.RLock()
	defer app.notificationMu.RUnlock()
	if time.Now().After(app.notificationExp) {
		return ""
	}
	return app.notification
}

// addDistance は走行距離を累計に加算する
func (app *App) addDistance(deltaKm float64) {
	app.totalKmMu.Lock()
	app.totalKmAccum += deltaKm
	totalKm := app.totalKmAccum
	app.totalKmMu.Unlock()
	app.maintMgr.UpdateTotalKm(totalKm)
}

// updateRealtimeData はリアルタイムデータをスレッドセーフに更新する
func (app *App) updateRealtimeData(data RealtimeData) {
	// ATF 最高油温はここで拾う。CAN 経路と ELM327 経路の両方が
	// 最後にここへ合流するので、収集点を1箇所に閉じ込められる。
	if data.ATFValid {
		app.noteATF(data.ATFTempC)
	}
	app.dataMu.Lock()
	app.latestData = data
	app.dataMu.Unlock()
}

// getRealtimeData はリアルタイムデータのコピーを返す
func (app *App) getRealtimeData() RealtimeData {
	app.dataMu.RLock()
	d := app.latestData
	app.dataMu.RUnlock()
	// Wi-Fi アイコンの状態は OBD の読み取りと無関係に変わる。データを組み立てる
	// 側 (CAN・ELM327・デモの 3 経路) に配らず、出口の 1 箇所で足す。
	d.NetState = app.wifi.State()
	return d
}

// sendMaintenanceStatusAsync はメンテナンス送信をバックグラウンドで実行する。
// 既に送信中の場合はスキップする（二重実行防止）。
func (app *App) sendMaintenanceStatusAsync(ctx context.Context) {
	if !app.maintSending.CompareAndSwap(false, true) {
		slog.Debug("メンテナンス送信スキップ（前回送信中）")
		return
	}
	go func() {
		defer app.maintSending.Store(false)
		app.sendMaintenanceStatus(ctx)
	}()
}

// retryPendingAsync はリトライをバックグラウンドで実行する。
// 既にリトライ中の場合はスキップする（二重実行防止）。
func (app *App) retryPendingAsync(ctx context.Context) {
	if !app.retrySending.CompareAndSwap(false, true) {
		slog.Debug("リトライスキップ（前回リトライ中）")
		return
	}
	go func() {
		defer app.retrySending.Store(false)
		app.client.RetryPending(ctx)
	}()
}

// sendMaintenanceStatus はメンテナンス状態をGASに送信し、レスポンスを処理する。
func (app *App) sendMaintenanceStatus(ctx context.Context) {
	app.maintSendMu.Lock()
	defer app.maintSendMu.Unlock()

	const maxRetries = 3

	for attempt := 0; attempt < maxRetries; attempt++ {
		oil := app.maintMgr.OilStatus()

		app.totalKmMu.Lock()
		odoApplied := app.odoApplied
		app.totalKmMu.Unlock()

		// 給油でトリップを畳んだ直後は、tracker が 0 を返す。
		// GAS へ送るのは畳む前の値でなければ、給油間の距離と燃費が
		// 外部の記録で 0 になる。
		// 給油イベントはペイロードを組み立てる前に押さえる。
		// 「この送信に給油が乗っているか」が、下のトリップ処理の分岐にも効く。
		refuelEvent := app.refuel.Event()

		tripKm, avgEco := app.tracker.DistanceKm(), app.tracker.AvgFuelEconomy()
		if refuelEvent != nil {
			// この送信に給油が乗っている。検出時に畳んであれば
			// tracker はほぼ 0 なので、畳む前の値を送る。
			// まだ畳んでいなければ tracker の現在値がそのまま正しい。
			if refuelEvent.TripFolded {
				tripKm, avgEco = refuelEvent.PrevTripKm, refuelEvent.PrevEcoKmpl
			}
		}

		payload := oilStatusPayload{
			OilCurrentKm:       oil.CurrentKm,
			OilRemainingKm:     oil.RemainingKm,
			OilAlert:           string(oil.Alert),
			TotalKm:            app.maintMgr.TotalKm(),
			TripKm:             tripKm,
			OdometerApplied:    odoApplied,
			AvgFuelEconomy:     avgEco,
			FuelRateCorrection: app.cfg.FuelRateCorrection,
			SentAt:             time.Now(),
		}

		// Pi の健全性を相乗りさせる。送信経路を増やさない。
		h := app.health.Status()
		payload.PiSoCTempC = h.SoCTempC
		payload.PiUnderVoltage = h.UnderVoltageNow || h.UnderVoltageEver
		payload.PiThrottled = h.ThrottledNow || h.ThrottledEver
		payload.PiUncleanShutdns = h.UncleanShutdowns
		payload.PiBootCount = h.BootCount
		payload.PiDiskWrittenGB = h.DiskWrittenGB
		payload.PiHealthAlert = h.Alert()
		if payload.PiHealthAlert != "" {
			slog.Warn("Pi健全性の警告", "alert", payload.PiHealthAlert,
				"soc_temp_c", h.SoCTempC, "unclean_shutdowns", h.UncleanShutdowns,
				"boot_count", h.BootCount)
		}

		// 給油を検出していれば相乗りさせる。送信経路を増やさない。
		if refuelEvent != nil {
			payload.RefuelDetected = true
			payload.RefuelAmountL = refuelEvent.AmountL
			payload.RefuelDeltaPt = refuelEvent.DeltaPt
			payload.RefuelFullTank = refuelEvent.FullTank
			payload.RefuelEventID = refuelEvent.ID()
			slog.Info("給油を自動検出",
				"before_pt", refuelEvent.BeforePt,
				"after_pt", refuelEvent.AfterPt,
				"delta_pt", refuelEvent.DeltaPt,
				"amount_l", refuelEvent.AmountL,
				"full_tank", refuelEvent.FullTank)
		}

		// 給油を載せた送信は、失敗しても再送キューに入れない。給油イベントは
		// 送れるまで検出器に残り (fuel.state にも保存される)、次の送信が必ず運ぶ。
		// キューに入れると、次の送信で記録された後にキューからも再送され、
		// 同じ給油が GAS に 2 行できる (2026-11-18 のクロスレビューの指摘)。
		send := app.client.SendWithResponse
		if refuelEvent != nil {
			send = app.client.SendWithResponseNoQueue
		}
		respBody, err := send(ctx, "maintenance", payload)
		if err != nil {
			return
		}
		slog.Info("メンテナンス状態送信完了")

		// 応答は給油イベントを消す前に読む。GAS が給油の記録を見送ったとき
		// (refuel_deferred) はイベントを残し、次の送信で送り直すため。
		var gasResp gasMaintenanceResponse
		parsed := false
		if len(respBody) > 0 {
			if err := json.Unmarshal(respBody, &gasResp); err != nil {
				slog.Warn("GASレスポンスJSON解析失敗", "error", err)
			} else {
				parsed = true
			}
		}

		// 送信できた給油イベントは消す。重複記録を防ぐ。
		if refuelEvent != nil && parsed && gasResp.RefuelDeferred {
			// GAS が重複確認のロックを取れず、記録を見送った。記録せずに
			// 「済み」にすると給油が失われるので、イベントを残して次の送信
			// (最長 5 分後) に任せる。
			slog.Warn("給油の記録を GAS が見送った。次の送信で送り直す",
				"refuel_event_id", refuelEvent.ID())
		} else if refuelEvent != nil {
			app.refuel.ClearEvent()
			app.noteRefuelRecorded()
			// 検出時にトリップを畳んであれば、ダイアログはここで完了まで進める。
			//
			// 以前は GAS の応答の trip_correction_km=0 を見て初めて進めていた。
			// 2026-11-18 の給油では、送信中に自動更新でメーターが再起動し、
			// 前のプロセスの送信は途中で切れ、新しいプロセスの応答では最後まで
			// 進まなかった。ダイアログは「記録」で止まり、停車のたびに 15 分
			// 出続けた。畳むのは検出時に済んでおり、記録もいま通ったので、
			// 応答を待つ理由が無い。下の trip_correction_km=0 の分岐は、
			// 既に進んでいれば何もしない (noteRefuelTripReset は false を返す)。
			if refuelEvent.TripFolded {
				_ = app.noteRefuelTripReset(refuelEvent.PrevTripKm, refuelEvent.PrevEcoKmpl)
			}
			// 畳んだ記録はここでは落とさない。この下でレスポンスの
			// TripReset を見るまで持つ。先に落とすと claimTripReset が
			// また通り、給油から通信までに走った分を消してしまう。
		}

		if !parsed {
			return
		}

		// pending_resets 処理（OILリセット）
		for _, id := range gasResp.PendingResets {
			if id == "oil_change" {
				app.maintMgr.ResetOil()
				slog.Info("オイル交換リセット")
			}
		}

		// ODO補正処理
		if gasResp.OdometerCorrection != nil && *gasResp.OdometerCorrection > 0 {
			newOdo := *gasResp.OdometerCorrection
			app.totalKmMu.Lock()
			app.totalKmAccum = newOdo
			app.odoApplied = true
			app.totalKmMu.Unlock()
			app.maintMgr.UpdateTotalKm(newOdo)
			slog.Info("ODO補正適用", "odometer_km", newOdo)
			continue
		}

		app.totalKmMu.Lock()
		if app.odoApplied {
			app.odoApplied = false
		}
		app.totalKmMu.Unlock()

		// トリップ補正処理
		//
		// 0 は給油による「新しいトリップを始めろ」(tracker.go:318)。
		// ダイアログに前のタンクの結果を出すため、消える前の値を控える。
		if gasResp.TripCorrectionKm != nil && *gasResp.TripCorrectionKm == 0 &&
			refuelEvent != nil && refuelEvent.TripFolded {
			// この 0 は、いま送った給油に対する応答。webhook.gs は給油を
			// 記録すると trip_correction_km に 0 を置く。検出時に畳んで
			// あるので、ここで SetDistance(0) を通すと、給油してから
			// 通信が終わるまでに走った分が消える。
			//
			// 判定にイベントの TripFolded を使うのは、これが「その給油に
			// ついて畳んだ」ことを指すため。フラグや距離で測ると、通信中に
			// 別の給油が入ったときに取り違える。
			_ = app.noteRefuelTripReset(refuelEvent.PrevTripKm, refuelEvent.PrevEcoKmpl)
			slog.Info("トリップ補正を省略", "reason", "給油検出時に畳み済み",
				"prev_trip_km", refuelEvent.PrevTripKm)
		} else if gasResp.TripCorrectionKm != nil {
			km := *gasResp.TripCorrectionKm
			if km == 0 {
				// 検出時に畳んでいれば tracker は 0 を返す。そのまま
				// 出すとダイアログの「前のタンク」が 0km になる。
				prevKm, prevEco := app.tracker.DistanceKm(), app.tracker.AvgFuelEconomy()
				if refuelEvent != nil && refuelEvent.TripFolded {
					prevKm, prevEco = refuelEvent.PrevTripKm, refuelEvent.PrevEcoKmpl
				}
				// 戻り値は見ない。GAS が明示した補正なので、既に畳んで
				// あっても下の SetDistance は必ず通す。
				_ = app.noteRefuelTripReset(prevKm, prevEco)
			}
			app.tracker.SetDistance(km)
			slog.Info("トリップ補正", "km", km)
		} else if gasResp.TripReset {
			// **ここでは tracker を畳まない。** 畳むのは給油を検出した
			// resetTripOnRefuel の1箇所だけにする。
			//
			// 経路を2つ持つと必ず競合する。送信には数秒かかり、その間に
			// 給油が検出されて別のゴルーチンが畳むことがある。フラグでも
			// refuelEvent の有無でも距離でも、判定と実行の間に隙間が空く。
			// 経路が1つなら隙間そのものが無い。
			//
			// GAS から畳ませたいときの経路は TripCorrectionKm=0 (上の分岐)。
			// 実際 webhook.gs は給油を記録したら trip_correction_km に 0 を
			// 置く。**trip_reset は GAS 側で一度も設定されていない** ので、
			// この分岐に入ること自体がまず無い。入ってもダイアログを
			// 進めるだけにしておく。
			prevKm, prevEco := app.tracker.DistanceKm(), app.tracker.AvgFuelEconomy()
			if refuelEvent != nil && refuelEvent.TripFolded {
				prevKm, prevEco = refuelEvent.PrevTripKm, refuelEvent.PrevEcoKmpl
			}
			_ = app.noteRefuelTripReset(prevKm, prevEco)
			slog.Info("トリップリセットは給油検出時に実施済み", "prev_trip_km", prevKm)
		}

		return
	}
}

// initializeFromGAS はWiFi接続を待機し、GASから状態復元とメンテナンス初回送信を行う
func (app *App) initializeFromGAS(ctx context.Context) {
	for i := 0; i < 30; i++ {
		select {
		case <-ctx.Done():
			return
		default:
		}
		if checkWiFi() {
			app.restoreFromGAS(ctx)
			app.sendMaintenanceStatus(ctx)
			return
		}
		time.Sleep(2 * time.Second)
	}
	slog.Warn("WiFi接続待ちタイムアウト、メンテナンス初回送信スキップ")
}

// restoreFromGAS はGASから累計走行距離とトリップ距離を復元する（起動時用）
func (app *App) restoreFromGAS(ctx context.Context) {
	restored, err := app.client.RestoreState(ctx)
	if err != nil || restored.TotalKm <= 0 {
		return
	}

	app.totalKmMu.Lock()
	if app.totalKmAccum < restored.TotalKm {
		app.totalKmAccum = restored.TotalKm
		app.totalKmMu.Unlock()
		app.maintMgr.UpdateTotalKm(restored.TotalKm)
		slog.Info("GASからODO復元", "total_km", restored.TotalKm)
	} else {
		app.totalKmMu.Unlock()
	}

	// トリップ距離をGASの給油記録と同期する。
	//
	// last_refuel_km は GAS 側で給油記録から決まる source of truth なので、
	// 累計走行距離との差がそのままトリップ距離になる。
	// 累計はローカルで維持されており走行で増えていくため、この式なら
	// 復元のタイミングがいつでも正しい値になる。
	if tripKm, ok := calcRestoredTripKm(app.maintMgr.TotalKm(), restored.LastRefuelKm); ok {
		// 実測が1つも無いときだけ入れる。実測があるなら触らない。
		//
		// GAS の距離はオドメーター由来の推定値で、上書きすると燃料も
		// 同じ比率で書き換わる。給油〜給油の燃料積算はレシートとの
		// 突き合わせに使うため、起動のたびに歪められては較正できない。
		if app.tracker.RestoreDistanceIfEmpty(tripKm) {
			slog.Info("GASからトリップ復元 (実測が無いため表示用。燃料は較正に使えない)",
				"trip_km", tripKm, "last_refuel_km", restored.LastRefuelKm)
		} else {
			slog.Info("GASのトリップ距離は使わない (実測を優先)",
				"gas_trip_km", tripKm, "local_trip_km", app.tracker.DistanceKm())
		}
	}
}

// calcRestoredTripKm は起動時に復元すべきトリップ距離を返す。
//
//	トリップ距離 = 現在の累計走行距離 − 前回給油時の累計走行距離
//
// 従来は GAS の trip_km が手元の値より大きいときだけ上書きしていた (#118)。
// これには2つの問題があった。
//
//  1. 一方向にしか動かない。給油直後で GAS 側が小さい値を持っていても
//     反映されず、古い大きな値が残り続ける。
//  2. WiFi 接続を待つ間 (最大60秒) に走った分だけ手元の値が増えるため、
//     復元されるかどうかが接続の速さに左右されるレースになっていた。
//     さらに「手元が0なら復元しない」という分岐があったため、WiFi が
//     すぐ繋がって一度も動いていない場合は復元自体が起きなかった。
//
// 累計走行距離から引く形にすれば、いつ呼んでも結果が同じになり、
// 上書きの向きを問う必要も無くなる。
func calcRestoredTripKm(totalKm, lastRefuelKm float64) (float64, bool) {
	if lastRefuelKm <= 0 || totalKm <= lastRefuelKm {
		return 0, false
	}
	return totalKm - lastRefuelKm, true
}
