package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// 確認が終わらなくても Up() は待たされないこと。
//
// これが外れると、2026-12-30 の「ルーターが落ちている間、毎分 2〜3 秒
// 画面が止まる」が戻ってくる。表示のループは Up() しか呼ばないので、
// ここが待たされなければ表示も止まらない。
func TestWiFiMonitor_UpDoesNotWaitForSlowCheck(t *testing.T) {
	release := make(chan struct{})
	entered := make(chan struct{})
	var calls atomic.Int32
	m := newWiFiMonitor(func() bool {
		if calls.Add(1) == 1 {
			return true // 最初の 1 回はすぐ返す
		}
		select {
		case entered <- struct{}{}:
		default:
		}
		<-release // 2 回目以降はカーネルに待たされている状態を真似る
		return false
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer close(release)
	go m.run(ctx, time.Millisecond)

	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("2 回目の確認が始まらない")
	}

	// 確認が止まったままでも、Up() はすぐ返り、最後に分かっている値を返す。
	done := make(chan bool, 1)
	go func() { done <- m.Up() }()
	select {
	case got := <-done:
		if !got {
			t.Error("Up() = false。止まる前に調べた結果 (true) を返すはず")
		}
	case <-time.After(time.Second):
		t.Fatal("Up() が確認の終わりを待っている")
	}
}

// 調べ直した結果が Up() に反映されること。
func TestWiFiMonitor_RefreshStoresResult(t *testing.T) {
	var up atomic.Bool
	m := newWiFiMonitor(up.Load)

	m.refresh()
	if m.Up() {
		t.Error("つながっていないのに Up() = true")
	}
	up.Store(true)
	m.refresh()
	if !m.Up() {
		t.Error("つながったのに Up() = false")
	}
	up.Store(false)
	m.refresh()
	if m.Up() {
		t.Error("切れたのに Up() = true のまま")
	}
}

// App を構造体リテラルで作ったテストから呼ばれても落ちないこと。
func TestWiFiMonitor_NilIsDown(t *testing.T) {
	var m *wifiMonitor
	if m.Up() {
		t.Error("nil の Up() = true")
	}
}
