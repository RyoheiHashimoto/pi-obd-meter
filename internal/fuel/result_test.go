package fuel

import (
	"math"
	"path/filepath"
	"sync"
	"testing"
)

func approx(a, b, tol float64) bool { return math.Abs(a-b) <= tol }

// 満タンから満タンなら、跳躍と使った量を平均し、燃費は距離 ÷ 入った量にする。
func TestCalcResult_FullToFullAverages(t *testing.T) {
	// 2026-10-10 の給油。レシートは 28.37L
	r := calcResult(64.37, 361.1, 12.68, true, 12.0)

	jump, used := 64.37*LitersPerPoint, 361.1/12.68
	if want := (jump + used) / 2; !approx(r.AmountL, want, 1e-9) {
		t.Errorf("量 = %.2f, want %.2f", r.AmountL, want)
	}
	if !approx(r.AmountL, 28.37, 1.0) {
		t.Errorf("量 = %.2f はレシート 28.37 から離れすぎ", r.AmountL)
	}
	if !approx(r.EcoKmpl*r.AmountL, 361.1, 1e-6) {
		t.Errorf("燃費 × 量 = %.1f が距離 361.1 と合わない", r.EcoKmpl*r.AmountL)
	}
	if r.EcoDiffKmpl == nil || !approx(*r.EcoDiffKmpl, r.EcoKmpl-12.0, 1e-9) {
		t.Errorf("前回との差が違う: %v", r.EcoDiffKmpl)
	}
}

// 平均してよい条件を満たさなければ、量は燃料計だけ、燃費は積算のまま出す。
func TestCalcResult_FallsBackToGauge(t *testing.T) {
	cases := []struct {
		name       string
		km, kmpl   float64
		fullToFull bool
	}{
		{"満タンでない", 250, 12.5, false},
		{"燃費が分からない", 250, 0, true},
		{"距離が無い", 0, 12.5, true},
		{"使った量と離れすぎ", 40, 12.5, true}, // 3.2L しか使っていないのに 22.5L 入った
	}
	for _, c := range cases {
		r := calcResult(50, c.km, c.kmpl, c.fullToFull, 0)
		if !approx(r.AmountL, 50*LitersPerPoint, 1e-9) {
			t.Errorf("%s: 量 = %.2f, want %.2f", c.name, r.AmountL, 50*LitersPerPoint)
		}
		if r.EcoKmpl != c.kmpl {
			t.Errorf("%s: 燃費 = %.2f, want %.2f", c.name, r.EcoKmpl, c.kmpl)
		}
		if r.EcoDiffKmpl != nil {
			t.Errorf("%s: 比べる相手が無いのに差を出した", c.name)
		}
	}
}

// 結果は再起動しても残り、次の給油が前回の燃費と比べられる。
func TestMarkTripFolded_ResultCarriesOver(t *testing.T) {
	p := filepath.Join(t.TempDir(), "fuel.json")

	refuel := func(before, after, km, kmpl float64) *Event {
		t.Helper()
		d0 := NewDetector(p)
		feed(d0, before, settleSamples)
		d := NewDetector(p)
		feed(d, after, settleSamples)
		if d.MarkTripFolded(km, kmpl) == nil {
			t.Fatal("給油を検出していない")
		}
		// 送る前に再起動しても、同じ結果が読める
		ev := NewDetector(p).Event()
		if ev == nil || ev.Result == nil {
			t.Fatal("結果が保存されていない")
		}
		d.ClearEvent()
		return ev
	}

	first := refuel(30, 95, 377.7, 12.6)
	if first.Result.EcoDiffKmpl != nil {
		t.Error("最初の給油なのに前回との差を出した")
	}
	if first.AmountL != 0 {
		t.Errorf("GAS へ送る量が変わった: %.2f (満タンは 0 のまま)", first.AmountL)
	}

	second := refuel(40, 95, 330, 13.4)
	if d := second.Result.EcoDiffKmpl; d == nil ||
		!approx(*d, second.Result.EcoKmpl-first.Result.EcoKmpl, 1e-9) {
		t.Errorf("前回との差が違う: %v", d)
	}

	// 途中で止めた給油の次は、満タンでも使った量は当てにならない
	partial := refuel(20, 60, 420, 12.5)
	if !approx(partial.Result.AmountL, 40*LitersPerPoint, 0.1) {
		t.Errorf("途中で止めた給油の量 = %.2f", partial.Result.AmountL)
	}
	after := refuel(30, 95, 190, 12.5)
	if !approx(after.Result.AmountL, 65*LitersPerPoint, 0.1) {
		t.Errorf("その次の満タンで使った量を混ぜた: %.2f", after.Result.AmountL)
	}
}

// 前の給油を送れないまま次の給油をしても、画面に出すのは今回入った分だけ。
func TestJumpPt_IsThisRefuelOnly(t *testing.T) {
	p := filepath.Join(t.TempDir(), "fuel.json")
	feed(NewDetector(p), 20, settleSamples)

	d1 := NewDetector(p)
	feed(d1, 95, settleSamples)
	d1.MarkTripFolded(400, 12.5) // 送れないまま (ClearEvent しない)

	feed(NewDetector(p), 60, settleSamples+5)
	// 60pt まで走って減った値を保存し直す
	d2 := NewDetector(p)
	d2.prev = 60
	feed(d2, 95, settleSamples)
	ev := d2.Event()
	if ev == nil {
		t.Fatal("2 回目の給油を検出していない")
	}
	if !approx(ev.JumpPt, 35, 0.1) {
		t.Errorf("JumpPt = %.1f, want 35", ev.JumpPt)
	}
	if !approx(ev.DeltaPt, 75, 0.1) {
		t.Errorf("DeltaPt = %.1f, want 75 (GAS へは 2 回分をまとめて送る)", ev.DeltaPt)
	}
}

// 畳む処理と、別ゴルーチンの送信完了 (ClearEvent) が重なっても、送信済みの給油が
// 状態ファイルに戻らない。-race で競合も見る。
func TestMarkTripFolded_ConcurrentClear(t *testing.T) {
	for range 30 {
		p := filepath.Join(t.TempDir(), "fuel.json")
		feed(NewDetector(p), 30, settleSamples)
		d := NewDetector(p)
		feed(d, 95, settleSamples)

		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); d.MarkTripFolded(377.7, 12.6) }()
		go func() { defer wg.Done(); d.ClearEvent() }()
		wg.Wait()

		if ev := NewDetector(p).Event(); ev != nil {
			t.Fatal("送信済みの給油が状態ファイルに戻った")
		}
	}
}
