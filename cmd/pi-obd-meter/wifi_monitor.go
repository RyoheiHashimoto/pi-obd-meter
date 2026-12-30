package main

import (
	"context"
	"log/slog"
	"sync/atomic"
	"time"
)

const (
	// wifiCheckInterval はネットワーク状態を調べ直す間隔。
	// 画面の表示と送信待ちの件数に使うだけなので、数秒遅れても困らない。
	wifiCheckInterval = 2 * time.Second
	// wifiCheckSlow を超えたら journal に残す。ふだんは 1ms もかからない。
	wifiCheckSlow = 500 * time.Millisecond
)

// wifiMonitor はネットワークが使えるかを、表示の流れとは別の goroutine で調べておく。
//
// 以前は obdProcessingLoop が OBD の読み取りごと (CAN 直結では 50ms ごと) に
// checkWiFi() を直接呼んでいた。checkWiFi はカーネルにインターフェースの一覧を
// 問い合わせるので、カーネル側が返事を待たせるとループごと止まる。
//
// 2026-12-30、車内ルーターが落ちている間、wifi-watchdog のつなぎ直しが失敗
// するたびに (毎分) 画面の更新が 2〜3 秒止まった。31 分で 80 回。止まった
// 瞬間は NetworkManager が wlan0 の接続失敗を記録した時刻と 0.01 秒単位で
// 一致し、その間も CAN の信号は欠けずに届いていて、メーター自身が出す OBD
// 要求だけが 2 秒途切れていた。
//
// 問い合わせにかかった時間そのものは、そのとき測っていない (推定のまま)。
// ここで測り、遅かったときだけ記録する。次にルーターが落ちたとき、
// 「画面は止まらず、この記録だけが出る」なら筋書きどおり。
type wifiMonitor struct {
	up    atomic.Bool
	check func() bool
}

func newWiFiMonitor(check func() bool) *wifiMonitor {
	return &wifiMonitor{check: check}
}

// Up は最後に調べた結果を返す。待たされない。
//
// テストは App を構造体リテラルで作ることがあり、そのとき m は nil になる。
func (m *wifiMonitor) Up() bool {
	if m == nil {
		return false
	}
	return m.up.Load()
}

func (m *wifiMonitor) refresh() {
	start := time.Now()
	m.up.Store(m.check())
	if d := time.Since(start); d > wifiCheckSlow {
		slog.Warn("ネットワーク状態の確認に時間がかかった", "ms", d.Milliseconds())
	}
}

// run は ctx が終わるまで interval ごとに調べ直す。最初の 1 回はすぐ調べる。
func (m *wifiMonitor) run(ctx context.Context, interval time.Duration) {
	m.refresh()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.refresh()
		}
	}
}
