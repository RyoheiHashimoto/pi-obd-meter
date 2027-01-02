package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"github.com/hashimoto/pi-obd-meter/internal/health"
	"html"
	"io"
	"io/fs"
	"log/slog"
	"math"
	"net/http"
	"os/exec"
	"runtime"
	"time"

	"github.com/hashimoto/pi-obd-meter/web"
)

// configResponse は /api/config のレスポンス
type configResponse struct {
	MaxSpeedKmh        int     `json:"max_speed_kmh"`
	Version            string  `json:"version"`
	EcoGradientMaxKmpl float64 `json:"eco_gradient_max_kmpl"`
	ThrottleIdlePct    float64 `json:"throttle_idle_pct"`
	ThrottleMaxPct     float64 `json:"throttle_max_pct"`
	TripWarnKm         float64 `json:"trip_warn_km"`
	TripDangerKm       float64 `json:"trip_danger_km"`
	MaxPS              float64 `json:"max_ps"`
	MaxTorqueKgfm      float64 `json:"max_torque_kgfm"`
	MaxTorqueRPM       int     `json:"max_torque_rpm"`
	MaxPSRPM           int     `json:"max_ps_rpm"`
	CoolantColdMax     int     `json:"coolant_cold_max"`
	CoolantNormalMax   int     `json:"coolant_normal_max"`
	CoolantWarningMax  int     `json:"coolant_warning_max"`
	CoolantColdLampMax int     `json:"coolant_cold_lamp_max"`
	CoolantHotYellow   int     `json:"coolant_hot_yellow_min"`
	CoolantHotRed      int     `json:"coolant_hot_red_min"`
	ATFLampYellowMin   int     `json:"atf_lamp_yellow_min"`
	ATFLampOrangeMin   int     `json:"atf_lamp_orange_min"`
	ATFLampRedMin      int     `json:"atf_lamp_red_min"`
}

// healthResponse は /api/health のレスポンス
type healthResponse struct {
	Status        string  `json:"status"`
	Version       string  `json:"version"`
	UptimeSec     int     `json:"uptime_sec"`
	OBDConnected  bool    `json:"obd_connected"`
	WiFiConnected bool    `json:"wifi_connected"`
	PendingCount  int     `json:"pending_count"`
	MemAllocMB    float64 `json:"mem_alloc_mb"`
	MemSysMB      float64 `json:"mem_sys_mb"`
	NumGoroutine  int     `json:"num_goroutine"`

	// Pi 本体の健全性 (#124)。電圧降下・SoC温度・不正終了の累計。
	// 専用の /api/pi-health を足そうとして GET /api/health を二重登録し、
	// 起動時パニックで実機が上がらなくなった。既存の応答に含める。
	Pi health.Status `json:"pi"`

	// 2画面目「状態画面」向け (#178)。SSH しないと分からなかったもの。
	ATFMaxC     float64 `json:"atf_max_c"`    // この走行の ATF 最高。0 は未取得
	LastSentAt  string  `json:"last_sent_at"` // 最後に送信が成功した時刻 (RFC3339)。空は未送信
	PendingFuel bool    `json:"pending_fuel"` // 未送信の給油イベントがあるか
}

// rfc3339OrEmpty はゼロ値なら空文字列を返す。
// 「一度も送信していない」と「1970年に送信した」を画面で区別するため。
func rfc3339OrEmpty(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.Format(time.RFC3339)
}

// writeJSON はJSONレスポンスを書き込む。エンコードエラー時はログに記録する。
func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Warn("JSONレスポンス書き込みエラー", "error", err)
	}
}

// corsMiddleware はCORSヘッダーを付与する（meter.htmlからのfetchリクエスト許可用）
func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == "OPTIONS" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// buildVersionPlaceholder は meter.html の <meta name="build-version"> に
// 置いてある目印。配信時にバイナリの版で置き換える (buildMux)。
const buildVersionPlaceholder = "__BUILD_VERSION__"

// buildMux はルーティングを組み立てる。
//
// startLocalAPI から切り出してある。net/http はパターンの二重登録で登録時に
// panic するため、サーバーを起動せずに mux を組むだけで衝突を検出できる。
// #137 で GET /api/health を既存と重複登録し、実機にデプロイされて初めて
// 起動時パニックが判明した。テストから呼べる形にして CI で捕まえる。
func (app *App) buildMux() *http.ServeMux {
	mux := http.NewServeMux()

	// --- Web UI配信 ---
	var webFS http.FileSystem
	if app.cfg.WebStaticDir != "" {
		webFS = http.Dir(app.cfg.WebStaticDir)
		slog.Info("Web UI: ファイルシステムから配信", "dir", app.cfg.WebStaticDir)
	} else {
		subFS, _ := fs.Sub(web.StaticFS, "static") //nolint:errcheck // 埋め込みFSなので失敗しない
		webFS = http.FS(subFS)
		slog.Info("Web UI: 埋め込みファイルから配信")
	}
	// キオスク (cog/WebKit) は location.reload() でも JS/CSS をキャッシュから
	// 出すことがあり、デプロイしても画面が古いままになる (#186)。
	// no-cache は「使う前に必ず問い合わせろ」の意味で、変わっていなければ
	// 304 が返るだけなので転送量は増えない。
	fileSrv := http.FileServer(webFS)
	mux.Handle("GET /", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		fileSrv.ServeHTTP(w, r)
	}))

	// meter.html だけは、配ったバイナリの版を埋め込んで返す。
	//
	// 画面は版が変わったら読み込み直す (main.js の startVersionCheck)。以前は
	// 比べる元の版を、読み込みから 30 秒以上たってから /api/config で取っていた。
	// auto-update はページを読み込んだ後でバイナリを入れ替えるので、その間に
	// 入れ替わると新しい版を元として記録してしまい、古い画面のまま気づかない。
	// 2026-10-02 に実車で起きた: cog がページを読んだのが 09:14:31、新しい版の
	// 起動が 09:14:56。auto-update の `systemctl restart kiosk` は、cog が
	// labwc の autostart から起動しているこの車では何もしない。
	// HTML に版を入れておけば、そのページを配ったバイナリの版で比べられる。
	mux.HandleFunc("GET /meter.html", func(w http.ResponseWriter, r *http.Request) {
		f, err := webFS.Open("/meter.html")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close() //nolint:errcheck // 読み取り専用
		b, err := io.ReadAll(f)
		if err != nil {
			http.Error(w, "meter.html を読めない", http.StatusInternalServerError)
			return
		}
		b = bytes.Replace(b, []byte(buildVersionPlaceholder), []byte(html.EscapeString(version)), 1)
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(b)
	})

	// --- 設定API（meter.htmlがmax_speed_kmhを取得する） ---
	mux.HandleFunc("GET /api/config", func(w http.ResponseWriter, r *http.Request) {
		d := app.cfg.EngineDisplacementL
		ecoGradientMax := app.cfg.EcoGradientMaxKmpl
		if ecoGradientMax <= 0 {
			ecoGradientMax = math.Round(20/d*10) / 10
		}
		estRange := app.cfg.FuelTankL * ecoGradientMax
		tripWarnKm := math.Round(estRange * 0.5)
		tripDangerKm := math.Round(estRange * 0.85)
		if app.cfg.TripWarnKm > 0 {
			tripWarnKm = app.cfg.TripWarnKm
		}
		if app.cfg.TripDangerKm > 0 {
			tripDangerKm = app.cfg.TripDangerKm
		}
		coolantColdMax := app.cfg.CoolantTemp.ColdMax
		if coolantColdMax <= 0 {
			coolantColdMax = 60
		}
		coolantNormalMax := app.cfg.CoolantTemp.NormalMax
		if coolantNormalMax <= 0 {
			coolantNormalMax = 100
		}
		coolantWarningMax := app.cfg.CoolantTemp.WarningMax
		if coolantWarningMax <= 0 {
			coolantWarningMax = 104
		}
		// 水温・AT 油温の表示の色の境目。設定ファイルは OTA で配られないので、
		// 書かれていない車でも既定値で色が付くようにする。
		coolantColdLampMax := app.cfg.CoolantTemp.ColdLampMax
		if coolantColdLampMax <= 0 {
			coolantColdLampMax = 55
		}
		coolantHotYellow := app.cfg.CoolantTemp.HotYellowMin
		if coolantHotYellow <= 0 {
			coolantHotYellow = 100
		}
		coolantHotRed := app.cfg.CoolantTemp.HotRedMin
		if coolantHotRed <= 0 {
			coolantHotRed = 105
		}
		atfLamp := app.cfg.ATFLamp
		if atfLamp.YellowMin <= 0 {
			atfLamp.YellowMin = 105
		}
		if atfLamp.OrangeMin <= 0 {
			atfLamp.OrangeMin = 110
		}
		if atfLamp.RedMin <= 0 {
			atfLamp.RedMin = 115
		}
		writeJSON(w, configResponse{
			MaxSpeedKmh:        app.cfg.MaxSpeedKmh,
			Version:            version,
			EcoGradientMaxKmpl: ecoGradientMax,
			ThrottleIdlePct:    app.cfg.ThrottleIdlePct,
			ThrottleMaxPct:     app.cfg.ThrottleMaxPct,
			TripWarnKm:         tripWarnKm,
			TripDangerKm:       tripDangerKm,
			MaxPS:              app.cfg.MaxPS,
			MaxTorqueKgfm:      app.cfg.MaxTorqueKgfm,
			MaxTorqueRPM:       app.cfg.MaxTorqueRPM,
			MaxPSRPM:           app.cfg.MaxPSRPM,
			CoolantColdMax:     coolantColdMax,
			CoolantNormalMax:   coolantNormalMax,
			CoolantWarningMax:  coolantWarningMax,
			CoolantColdLampMax: coolantColdLampMax,
			CoolantHotYellow:   coolantHotYellow,
			CoolantHotRed:      coolantHotRed,
			ATFLampYellowMin:   atfLamp.YellowMin,
			ATFLampOrangeMin:   atfLamp.OrangeMin,
			ATFLampRedMin:      atfLamp.RedMin,
		})
	})

	// --- リアルタイムAPI（デバッグ/フォールバック用） ---
	mux.HandleFunc("GET /api/realtime", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, app.getRealtimeData())
	})

	// --- WebSocketリアルタイム配信 ---
	if app.wsHub != nil {
		mux.HandleFunc("GET /ws/realtime", app.wsHub.HandleWebSocket)
	}

	// --- ヘルスチェックAPI ---
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		d := app.getRealtimeData()
		var mem runtime.MemStats
		runtime.ReadMemStats(&mem)
		writeJSON(w, healthResponse{
			Status:        "ok",
			Version:       version,
			UptimeSec:     int(time.Since(app.startedAt).Seconds()),
			OBDConnected:  d.OBDConnected,
			WiFiConnected: d.WiFiConnected,
			PendingCount:  d.PendingCount,
			MemAllocMB:    float64(mem.Alloc) / 1024 / 1024,
			MemSysMB:      float64(mem.Sys) / 1024 / 1024,
			NumGoroutine:  runtime.NumGoroutine(),
			Pi:            app.health.Status(),
			ATFMaxC:       app.ATFMaxC(),
			LastSentAt:    rfc3339OrEmpty(app.client.LastSentAt()),
			PendingFuel:   app.refuel.Event() != nil,
		})
	})

	// --- オイル交換状態API ---
	mux.HandleFunc("GET /api/maintenance", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, app.maintMgr.OilStatus())
	})

	// --- 故障コードAPI ---
	//
	// 始動時に1回読んだ結果を返す。read が false なら未読で、
	// stored が空でも「異常なし」ではない。
	mux.HandleFunc("GET /api/dtc", func(w http.ResponseWriter, r *http.Request) {
		d := app.getRealtimeData()
		writeJSON(w, app.dtc.Snapshot(d.MIL, d.DTCCount))
	})

	// --- クライアントエラーログ: フロントから JS エラー/ watchdog 検知を受け取り journal に記録 ---
	mux.HandleFunc("POST /api/client-error", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		slog.Warn("client error", "payload", body)
		w.WriteHeader(http.StatusNoContent)
	})

	// --- キオスク停止API（タッチパネルから Chromium を終了する） ---
	mux.HandleFunc("POST /api/kiosk/stop", func(w http.ResponseWriter, r *http.Request) {
		slog.Info("キオスク停止リクエスト受信")
		writeJSON(w, map[string]string{"status": "closing"})
		go func() {
			time.Sleep(500 * time.Millisecond)
			if err := exec.Command("pkill", "chromium").Run(); err != nil {
				slog.Warn("Chromium停止失敗", "error", err)
			}
		}()
	})
	return mux
}

// startLocalAPI はローカルHTTPサーバーを起動する。
// meter.html の配信と、リアルタイムデータ・設定・メンテナンスのJSON APIを提供する。
// ctx がキャンセルされると graceful shutdown する。
func (app *App) startLocalAPI(ctx context.Context) {
	mux := app.buildMux()

	addr := fmt.Sprintf(":%d", app.cfg.LocalAPIPort)
	srv := &http.Server{
		Addr:    addr,
		Handler: corsMiddleware(mux),
	}

	// WebSocket Hub のブロードキャストループ起動
	if app.wsHub != nil {
		go app.wsHub.Run(ctx)
		slog.Info("WebSocket 配信有効", "interval_ms", app.cfg.WebSocket.BroadcastIntervalMs, "max_clients", app.cfg.WebSocket.MaxClients)
	}

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			slog.Warn("HTTPサーバーシャットダウンエラー", "error", err)
		}
	}()

	slog.Info("ローカルAPI起動", "addr", addr)
	if err := srv.ListenAndServe(); err != http.ErrServerClosed {
		slog.Error("HTTPサーバーエラー", "error", err)
	}
}
