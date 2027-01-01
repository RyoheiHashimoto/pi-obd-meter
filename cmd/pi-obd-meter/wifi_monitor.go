package main

import (
	"context"
	"log/slog"
	"net"
	"net/url"
	"sync/atomic"
	"time"
)

const (
	// wifiCheckInterval はネットワーク状態を調べ直す間隔。
	// 画面の表示と送信待ちの件数に使うだけなので、数秒遅れても困らない。
	wifiCheckInterval = 2 * time.Second
	// wifiCheckSlow を超えたら journal に残す。ふだんは 1ms もかからない。
	wifiCheckSlow = 500 * time.Millisecond

	// netProbeTimeout は「ネットに出られるか」の確認 1 回の上限。名前解決も含む。
	netProbeTimeout = 3 * time.Second
	// netProbeEvery は、つながっている間の確認の間隔。切れている間は
	// wifiCheckInterval ごとに確かめ、つながった瞬間を早く拾う。
	netProbeEvery = 30 * time.Second
	// netSearchWindow は、つながっていないときに「探している」と見なす長さ。
	// 起動から、または最後につながっていた時刻から数える。ふだんは起動から
	// 2 分以内につながるので、3 分たっても来なければ待っても来ない
	// (ルーターが寝ている、など) と見て消灯にする。
	netSearchWindow = 3 * time.Minute
)

// 画面の Wi-Fi アイコンの状態 (RealtimeData.NetState)。
const (
	netStateOn        = "on"        // ネットに出られる → 点灯
	netStateSearching = "searching" // まだ探している → 点滅
	netStateOff       = "off"       // 待っても来ない → 消灯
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

	// ネットに実際に出られるか。Up (インターフェースに IP がある) だけでは、
	// ルーターにはつながっているのに外へ出られない場合も真になる。更新の確認も
	// 記録の送信も、外へ出られて初めてできる。
	// probe が nil なら確かめる先が無いので、Up をそのまま使う。
	probe      func() bool
	online     atomic.Bool
	lastProbe  time.Time    // run の goroutine だけが触る
	lastOnline atomic.Int64 // 最後につながっていた時刻 (UnixNano)。0 = まだ一度も
	startedAt  time.Time
	now        func() time.Time
}

func newWiFiMonitor(check func() bool) *wifiMonitor {
	return &wifiMonitor{check: check, startedAt: time.Now(), now: time.Now}
}

// withProbe は「ネットに出られるか」の確かめ方を差し込む。
func (m *wifiMonitor) withProbe(probe func() bool) *wifiMonitor {
	m.probe = probe
	return m
}

// tcpProbe は rawURL のホストへ TCP でつなげるかを確かめる関数を返す。
// つないですぐ閉じるだけで、何も送らない。名前解決・経路・相手の応答が
// そろって初めて成功するので、「記録を送れる状態か」の目安になる。
// rawURL が空や不正なら nil を返す (確かめる先が無い)。
func tcpProbe(rawURL string) func() bool {
	u, err := url.Parse(rawURL)
	if err != nil || u.Hostname() == "" {
		return nil
	}
	port := u.Port()
	if port == "" {
		port = "443"
		if u.Scheme == "http" {
			port = "80"
		}
	}
	addr := net.JoinHostPort(u.Hostname(), port)
	return func() bool {
		conn, err := net.DialTimeout("tcp", addr, netProbeTimeout)
		if err != nil {
			return false
		}
		_ = conn.Close()
		return true
	}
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

// Online はネットに出られるか (最後に確かめた結果) を返す。待たされない。
func (m *wifiMonitor) Online() bool {
	if m == nil {
		return false
	}
	return m.online.Load()
}

// State は画面の Wi-Fi アイコンの状態を返す。
func (m *wifiMonitor) State() string {
	if m == nil {
		return netStateOff
	}
	if m.Online() {
		return netStateOn
	}
	since := m.startedAt
	if t := m.lastOnline.Load(); t != 0 {
		since = time.Unix(0, t)
	}
	if m.now().Sub(since) < netSearchWindow {
		return netStateSearching
	}
	return netStateOff
}

func (m *wifiMonitor) refresh() {
	start := time.Now()
	up := m.check()
	m.up.Store(up)
	if d := time.Since(start); d > wifiCheckSlow {
		slog.Warn("ネットワーク状態の確認に時間がかかった", "ms", d.Milliseconds())
	}
	m.refreshOnline(up)
}

// refreshOnline は「ネットに出られるか」を更新する。
func (m *wifiMonitor) refreshOnline(up bool) {
	now := m.now()
	online := up
	switch {
	case !up:
		// インターフェースに IP が無ければ、確かめるまでもない
	case m.probe == nil:
		// 確かめる先が無い。IP があればつながっている扱いにする
	case m.online.Load() && now.Sub(m.lastProbe) < netProbeEvery:
		return // つながっている間は netProbeEvery に 1 回だけ確かめる
	default:
		m.lastProbe = now
		online = m.probe()
	}
	if online {
		m.lastOnline.Store(m.now().UnixNano())
	}
	m.online.Store(online)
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
