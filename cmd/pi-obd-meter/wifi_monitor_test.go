package main

import (
	"context"
	"net"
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

// 時計を手で進められる監視を作る。
func testNetMonitor(up, reach *atomic.Bool, probes *atomic.Int32) (*wifiMonitor, *time.Time) {
	clock := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	m := newWiFiMonitor(up.Load).withProbe(func() bool {
		probes.Add(1)
		return reach.Load()
	})
	m.startedAt = clock
	m.now = func() time.Time { return clock }
	return m, &clock
}

// Wi-Fi アイコンの 3 状態。起動から 3 分は「探している」、過ぎたら消灯、
// つながれば点灯。切れたら、最後につながっていた時刻から 3 分だけ探す。
func TestWiFiMonitor_State(t *testing.T) {
	var up, reach atomic.Bool
	var probes atomic.Int32
	m, clock := testNetMonitor(&up, &reach, &probes)
	step := func(d time.Duration) {
		*clock = clock.Add(d)
		m.refresh()
	}

	step(0)
	if got := m.State(); got != netStateSearching {
		t.Errorf("起動直後: %q, want %q", got, netStateSearching)
	}
	step(2*time.Minute + 58*time.Second)
	if got := m.State(); got != netStateSearching {
		t.Errorf("起動 2 分 58 秒: %q, want %q", got, netStateSearching)
	}
	step(2 * time.Second)
	if got := m.State(); got != netStateOff {
		t.Errorf("起動 3 分: %q, want %q (待っても来ないので消灯)", got, netStateOff)
	}

	// ルーターにはつながったが、まだ外へ出られない
	up.Store(true)
	step(2 * time.Second)
	if got := m.State(); got != netStateOff {
		t.Errorf("IP はあるが外へ出られない: %q, want %q", got, netStateOff)
	}

	// 外へ出られるようになった
	reach.Store(true)
	step(2 * time.Second)
	if got := m.State(); got != netStateOn {
		t.Errorf("つながった: %q, want %q", got, netStateOn)
	}

	// 走行中に切れた。最後につながっていた時刻から 3 分は探す
	up.Store(false)
	step(10 * time.Second)
	if got := m.State(); got != netStateSearching {
		t.Errorf("切れた直後: %q, want %q", got, netStateSearching)
	}
	step(3 * time.Minute)
	if got := m.State(); got != netStateOff {
		t.Errorf("切れて 3 分超: %q, want %q", got, netStateOff)
	}
}

// つながっている間は 30 秒に 1 回しか確かめない (通信量を食わない)。
// 切れている間は毎回確かめて、つながった瞬間を早く拾う。
func TestWiFiMonitor_ProbePacing(t *testing.T) {
	var up, reach atomic.Bool
	var probes atomic.Int32
	m, clock := testNetMonitor(&up, &reach, &probes)
	tick := func(n int) {
		for i := 0; i < n; i++ {
			*clock = clock.Add(wifiCheckInterval)
			m.refresh()
		}
	}

	tick(5)
	if got := probes.Load(); got != 0 {
		t.Errorf("IP が無い間に %d 回確かめた。確かめるまでもない", got)
	}

	up.Store(true)
	tick(5)
	if got := probes.Load(); got != 5 {
		t.Errorf("外へ出られない間: %d 回, want 5 (毎回確かめる)", got)
	}

	reach.Store(true)
	tick(1) // ここでつながる
	base := probes.Load()
	tick(14) // 28 秒。まだ 30 秒たっていない
	if got := probes.Load() - base; got != 0 {
		t.Errorf("つながってから 28 秒の間に %d 回確かめた, want 0", got)
	}
	tick(2) // 32 秒
	if got := probes.Load() - base; got != 1 {
		t.Errorf("つながってから 32 秒: %d 回, want 1", got)
	}
}

// 確かめる先が無い (webhook_url が空) ときは、IP があればつながっている扱い。
func TestWiFiMonitor_NoProbeFollowsUp(t *testing.T) {
	var up atomic.Bool
	m := newWiFiMonitor(up.Load).withProbe(tcpProbe(""))
	m.refresh()
	if m.Online() {
		t.Error("IP が無いのに Online() = true")
	}
	up.Store(true)
	m.refresh()
	if !m.Online() || m.State() != netStateOn {
		t.Errorf("IP があるのに Online() = %v, State() = %q", m.Online(), m.State())
	}
}

func TestTCPProbe(t *testing.T) {
	for _, bad := range []string{"", "://", "not a url"} {
		if tcpProbe(bad) != nil {
			t.Errorf("tcpProbe(%q) が nil でない。確かめる先が無いはず", bad)
		}
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Skip("待ち受けを作れない:", err)
	}
	addr := ln.Addr().String()
	if p := tcpProbe("http://" + addr + "/exec"); p == nil || !p() {
		t.Error("待ち受けている相手につながらない")
	}
	_ = ln.Close()
	if p := tcpProbe("http://" + addr + "/exec"); p == nil || p() {
		t.Error("閉じた相手につながったことになっている")
	}
}
