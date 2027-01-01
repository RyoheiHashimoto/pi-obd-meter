package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testApp(t *testing.T) *App {
	t.Helper()
	cfg := Config{MaintenancePath: t.TempDir() + "/m.json"}
	return newApp(cfg)
}

// ルートの二重登録は起動時パニックになる。
//
// #137 で GET /api/health を既存と重複して登録し、実機にデプロイされて
// 初めて起動時パニックが判明した。auto-update のロールバックで救われたが、
// 検出がデプロイ後だったのは遅すぎる。
//
// net/http は登録時に panic するので、mux を組むだけで検出できる。
func TestBuildMux_NoRouteConflict(t *testing.T) {
	defer func() {
		if r := recover(); r != nil {
			t.Fatalf("ルート登録でパニックした: %v", r)
		}
	}()
	if mux := testApp(t).buildMux(); mux == nil {
		t.Fatal("mux が nil")
	}
}

// /api/health が Pi 本体の健全性を含むこと。
// 専用エンドポイントを足すのではなく既存の応答に含める方針 (#137 の反省)。
func TestHealthEndpoint_IncludesPiStatus(t *testing.T) {
	h := testApp(t).buildMux()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{`"pi"`, `"soc_temp_c"`, `"unclean_shutdowns"`} {
		if !strings.Contains(body, want) {
			t.Errorf("応答に %s が無い: %s", want, body)
		}
	}
}

// 主要なエンドポイントが登録されていること。
func TestBuildMux_CoreRoutes(t *testing.T) {
	h := testApp(t).buildMux()
	for _, path := range []string{"/api/realtime", "/api/health", "/api/config"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code == http.StatusNotFound {
			t.Errorf("%s が登録されていない", path)
		}
	}
}

// 水温・AT 油温の表示の色の境目が /api/config に出ること。
//
// 設定ファイルは OTA で配られない。車の config.json に項目が無くても
// 既定値が出なければ、配った画面の色が一度も変わらないままになる。
func TestConfigEndpoint_LampThresholds(t *testing.T) {
	get := func(t *testing.T, cfg Config) map[string]any {
		t.Helper()
		cfg.MaintenancePath = t.TempDir() + "/m.json"
		rec := httptest.NewRecorder()
		newApp(cfg).buildMux().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/config", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var got map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("応答が JSON でない: %v", err)
		}
		return got
	}
	check := func(t *testing.T, got map[string]any, want map[string]float64) {
		t.Helper()
		for k, w := range want {
			if v, ok := got[k].(float64); !ok || v != w {
				t.Errorf("%s = %v, want %v", k, got[k], w)
			}
		}
	}

	t.Run("設定に無ければ既定値", func(t *testing.T) {
		check(t, get(t, Config{EngineDisplacementL: 1.3}), map[string]float64{
			"coolant_cold_max":       60,
			"coolant_cold_lamp_max":  55,
			"coolant_hot_yellow_min": 100,
			"coolant_hot_red_min":    105,
			"atf_lamp_yellow_min":    100,
			"atf_lamp_orange_min":    110,
			"atf_lamp_red_min":       120,
		})
	})
	// 車の config.json には cold_max: 60 が書かれている。設定ファイルは OTA で
	// 配られないので、ランプの境目を cold_max から取ると 55 に下げられない。
	t.Run("cold_max が書かれていてもランプは既定値", func(t *testing.T) {
		check(t, get(t, Config{
			EngineDisplacementL: 1.3,
			CoolantTemp:         CoolantTempConfig{ColdMax: 60, NormalMax: 100, WarningMax: 104},
		}), map[string]float64{
			"coolant_cold_max":      60,
			"coolant_cold_lamp_max": 55,
		})
	})
	t.Run("設定に書けば上書き", func(t *testing.T) {
		check(t, get(t, Config{
			EngineDisplacementL: 1.3,
			CoolantTemp:         CoolantTempConfig{ColdMax: 50, ColdLampMax: 45, HotYellowMin: 98, HotRedMin: 103},
			ATFLamp:             ATFLampConfig{YellowMin: 95, OrangeMin: 100, RedMin: 120},
		}), map[string]float64{
			"coolant_cold_max":       50,
			"coolant_cold_lamp_max":  45,
			"coolant_hot_yellow_min": 98,
			"coolant_hot_red_min":    103,
			"atf_lamp_yellow_min":    95,
			"atf_lamp_orange_min":    100,
			"atf_lamp_red_min":       120,
		})
	})
}
