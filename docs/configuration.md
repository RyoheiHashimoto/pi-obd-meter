# 設定ガイド

`configs/config.json` で車両ごとのパラメータを設定する。

## 設定例 (DYデミオ)

```json
{
  "serial_port": "/dev/rfcomm0",
  "webhook_url": "https://script.google.com/macros/s/XXXXXX/exec",
  "poll_interval_ms": 500,
  "local_api_port": 9090,
  "maintenance_path": "/var/lib/pi-obd-meter/maintenance.json",
  "obd_protocol": "6",
  "max_speed_kmh": 180,
  "engine_displacement_l": 1.3,
  "initial_odometer_km": 98000,
  "throttle_idle_pct": 1,
  "throttle_max_pct": 197,
  "fuel_tank_l": 40,
  "fuel_rate_correction": 1.3,
  "oil_change": {"interval_km": 3000, "warning_km": 2500, "danger_km": 4000},
  "coolant_temp": {"cold_max": 60, "normal_max": 100, "warning_max": 104},
  "eco_gradient_max_kmpl": 15,
  "brightness": {...}
}
```

---

## 全パラメータ一覧

### 通信・接続

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `can_interface` | string | `""` | CAN インタフェース名 (例: `"can0"`)。**設定すると CAN 直結モード (主)**。空なら ELM327 フォールバック |
| `serial_port` | string | `"/dev/rfcomm0"` | ELM327 のシリアルポート (can_interface 空時のみ使用) |
| `webhook_url` | string | `""` | GAS Webhook の URL。空の場合はデータ送信しない |
| `obd_protocol` | string | `"6"` | ELM327 の ATSP コマンド値。`"0"`=自動検出, `"6"`=CAN 11bit 500k |
| `poll_interval_ms` | int | `50` | OBD 取得間隔 (ms)。CAN 直結なら 50、ELM327 なら 200 推奨 |
| `local_api_port` | int | `9090` | メーター UI 用のローカル API ポート |

### 車両パラメータ

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `engine_displacement_l` | float | `1.3` | エンジン排気量 (L)。燃費推定・ECO閾値の自動導出に使用 |
| `max_speed_kmh` | int | `180` | 速度メーターの最大表示値 (km/h) |
| `initial_odometer_km` | float | `0` | 初期累積走行距離 (km)。メーター実値に合わせて設定 |
| `fuel_tank_l` | float | `40` | 燃料タンク容量 (L)。TRIP 警告閾値の導出に使用 |
| `fuel_rate_correction` | float | `1.3` | 燃料レート補正係数。理論値と実燃費の乖離を補正 |

### スロットル表示

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `throttle_idle_pct` | float | `1` | CAN LOAD 生値のアイドル基準。表示のゼロ基準 |
| `throttle_max_pct` | float | `197` | CAN LOAD 生値の全開基準。表示の100%基準 |
| `throttle_dim_zone` | float | `5` | アイドル付近で暗く表示する範囲 |

> **車種依存度: 高。** CAN LOAD の生値範囲は車種によって異なる。
> 実車でアイドル時・全開時の値を読み取って設定する。

### ファイルパス

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `maintenance_path` | string | `"/var/lib/pi-obd-meter/maintenance.json"` | メンテナンス状態の保存先 |

**Web UI の配信元は設定ファイルでは変えられない。** 常にバイナリ埋め込み (go:embed) から配る。
開発でファイルから配りたいときだけ `-web-dir <path>` を渡す:

```bash
./pi-obd-meter -config configs/config.mac.json -web-dir ./web/static -demo
```

以前は `web_static_dir` で指定できたが、Pi の設定が `/opt/pi-obd-meter/web/static` を指しており、
そこは overlayfs の上層 (tmpfs) で再起動のたびに中身が古い版へ戻る。設定ファイルは git 管理外で
OTA からも更新できないため、UI の更新が車に届かない状態が続いていた (2026-09-24 に実機で確認)。

---

## 輝度設定

時刻ベースで画面輝度を自動調整する。`brightness` オブジェクトで設定。

```json
{
  "brightness": {
    "hdmi_output": "HDMI-A-1",
    "schedule": [
      {"hour": 5,  "brightness": 0.6, "label": "早朝"},
      {"hour": 7,  "brightness": 1.0, "label": "昼間"},
      {"hour": 17, "brightness": 0.7, "label": "夕方"},
      {"hour": 19, "brightness": 0.5, "label": "夜間"},
      {"hour": 22, "brightness": 0.3, "label": "深夜"}
    ]
  }
}
```

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `hdmi_output` | string | `"HDMI-1"` | xrandr の出力名 |
| `schedule[].hour` | int | — | 時間帯の開始時刻 (0-23) |
| `schedule[].brightness` | float | — | 輝度 (0.0-1.0) |

- 1分間隔でチェック、値変更時のみ `xrandr --brightness` を実行
- 0:00-4:59 はスケジュール最後のエントリの輝度を継続

---

## オイル交換リマインダー

```json
{
  "oil_change": {
    "interval_km": 3000,
    "warning_km": 2500,
    "danger_km": 4000
  }
}
```

| フィールド | 型 | デフォルト | 説明 |
|---|---|---|---|
| `interval_km` | int | `3000` | オイル交換推奨間隔 (km) |
| `warning_km` | int | `2500` | 橙表示（警告）開始距離 (km) |
| `danger_km` | int | `4000` | 赤表示（超過）開始距離 (km) |

メーター右パネルに OIL CHANGE ランプとして表示。走行距離に応じて 消灯 → 橙 → 赤 と遷移する。

---

## 冷却水温設定

```json
{
  "coolant_temp": {
    "cold_max": 60,
    "normal_max": 100,
    "warning_max": 104,
    "cold_lamp_max": 55,
    "hot_yellow_min": 100,
    "hot_red_min": 105
  }
}
```

| フィールド | 型 | デフォルト | 説明 |
|---|---|---|---|
| `cold_max` | int | `60` | 暖機中（青表示）の上限温度 (°C)。今の画面では使っていない（TEMP の行が無いため） |
| `normal_max` | int | `100` | 正常（緑表示）の上限温度 (°C) |
| `warning_max` | int | `104` | 警告（橙表示）の上限温度 (°C)。超過で赤表示 |
| `cold_lamp_max` | int | `55` | 水温の表示を青にする上限 (°C)。これ未満で青。`cold_max` とは別に持つ（車の設定ファイルは OTA で配られないので、`cold_max` が書かれたままの車でもこの既定値が効くように） |
| `hot_yellow_min` | int | `100` | 水温の表示を黄にする温度 (°C)。これ以上で黄 |
| `hot_red_min` | int | `105` | 水温の表示を赤にする温度 (°C)。これ以上で赤 |

---

## AT 油温ランプ設定

速度ゲージの下の AT 油温の表示を、黄・橙・赤にする温度。設定に無ければデフォルトになる（設定ファイルは OTA で配られないため）。
境目の根拠は [meter-indicators.md](meter-indicators.md) の「水温・AT 油温」。

```json
{
  "atf_lamp": {
    "yellow_min": 105,
    "orange_min": 110,
    "red_min": 115
  }
}
```

| フィールド | 型 | デフォルト | 説明 |
|---|---|---|---|
| `yellow_min` | int | `105` | これ以上で黄 (°C) |
| `orange_min` | int | `110` | これ以上で橙 (°C) |
| `red_min` | int | `115` | これ以上で赤 (°C) |

---

## ECO グラデーション設定

```json
{
  "eco_gradient_max_kmpl": 15
}
```

| パラメータ | 型 | デフォルト | 説明 |
|---|---|---|---|
| `eco_gradient_max_kmpl` | float | `15` | 2026-12-11 までは ECO 行 (平均燃費) の HSL グラデーション最大値 (km/L、0 km/L = 赤、この値 = 緑) だった。**2026-12-12 から画面の色には使わない** (ECO 行の色は瞬間燃費と平均燃費の比で決める。`docs/meter-indicators.md`)。`/api/config` の TRIP 警告距離 (`trip_warn_km`・`trip_danger_km`) の導出には今も使う |

---

## WebSocket 設定

```json
{
  "websocket": {
    "enabled": true,
    "broadcast_interval_ms": 50,
    "max_clients": 3
  }
}
```

| フィールド | 型 | デフォルト | 説明 |
|---|---|---|---|
| `enabled` | bool | `true` | WebSocket リアルタイム配信の有効/無効 |
| `broadcast_interval_ms` | int | `50` | ブロードキャスト間隔 (ms) |
| `max_clients` | int | `3` | 同時接続クライアント数の上限 |

メーター UI は WebSocket (`/ws/realtime`) を優先し、接続失敗時は HTTP (`/api/realtime`) にフォールバックする。

---

## 車種チューニング

他車種に適用する際にチェックが必要な項目。

### config.json で対応（ビルド不要）

| 項目 | パラメータ | DYデミオ | 例: 2.0L セダン |
|---|---|---|---|
| エンジン排気量 | `engine_displacement_l` | 1.3 | 2.0 |
| スロットルアイドル (CAN LOAD 生値) | `throttle_idle_pct` | 1 | 車種による |
| スロットル最大 (CAN LOAD 生値) | `throttle_max_pct` | 197 | 車種による |
| 燃料タンク容量 | `fuel_tank_l` | 40 | 60 |
| 燃料レート補正係数 | `fuel_rate_correction` | 1.3 | 給油燃費と比較して調整 |
| メーター最大速度 | `max_speed_kmh` | 180 | 260 |
| OBDプロトコル | `obd_protocol` | "6" (CAN 11bit) | "0" (自動検出) |
| オイル交換間隔 | `oil_change` | 3000 km | 車種推奨間隔に合わせる |

### 排気量・タンク容量から自動導出される値

排気量とタンク容量を設定すれば、以下の閾値が自動で算出される:

| 項目 | 導出式 | 1.3L/40L | 2.0L/60L |
|---|---|---|---|
| アイドル燃料消費 | `0.6 × 排気量` L/h | 0.78 | 1.20 |
| TRIP 警告 (km) | `tank × ecoGradientMax × 0.5` | 300 | 450 |
| TRIP 危険 (km) | `tank × ecoGradientMax × 0.85` | 510 | 765 |

### `fuel_rate_correction` の調整方法

1. 給油時に満タン法で実燃費を計算
2. メーターの ECO 表示値（平均燃費）と比較
3. 補正係数 = 理論燃費 / 実燃費
4. 例: 理論値 16 km/L に対して実燃費 12 km/L → `fuel_rate_correction = 1.33`

数回の給油で傾向を見て調整するとよい。

### ハードコード値（ソース変更が必要）

一般的な車種ではそのまま使えるが、必要に応じて変更可能な値。
詳細は [calculation-logic.md](calculation-logic.md) を参照。

| 項目 | ファイル | 現在値 | 汎用性 |
|---|---|---|---|
| 速度帯カラー閾値 | `gauge.js` | 120/100/80/60/30 km/h | ほぼ汎用 |
| 水温閾値 | `indicators.js` | 70/105 °C | ほぼ汎用 |
| RPM閾値 | `indicators.js` | 3000/4500 rpm | 車種による |
| エンブレ負荷閾値 | `fuel.go` | 5.0% | ほぼ汎用 |
| エンブレMAP閾値 | `fuel.go` | 30.0 kPa | ほぼ汎用 |
| 燃費表示最低速度 | `fuel.go` | 10.0 km/h | ほぼ汎用 |
