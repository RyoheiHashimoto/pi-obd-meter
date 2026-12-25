package fuel

import "math"

// Result は、給油の結果として画面に出す値。給油を検出してトリップを畳むときに
// 1 回だけ計算し、イベントと一緒に保存する (再起動しても同じ値を出すため)。
//
// GAS へ送る給油量 (Event.AmountL) とは別物。あちらは満タンなら今までどおり
// 0 (量は言わない) で、記録の意味を変えない。
type Result struct {
	AmountL float64 `json:"amount_l"`           // 入った量の推定 (L)
	EcoKmpl float64 `json:"eco_kmpl,omitempty"` // 前のタンクの燃費 (km/L)。0 = 不明
	// 1 つ前の給油のときに出した燃費との差。比べる相手が無ければ nil。
	EcoDiffKmpl *float64 `json:"eco_diff_kmpl,omitempty"`
}

// maxEstimateGapL は、2 つの推定がこれより離れていたら平均しない差 (L)。
//
// 下の表で最も離れたのは 2026-09-18 の 6.7L。それを超えて離れるのは、
// トリップが途中から始まっている (状態ファイルの消失など) ときと見なす。
const maxEstimateGapL = 8.0

// calcResult は給油の結果を求める。
//
//	jumpPt     この給油での燃料計の跳躍 (ポイント)
//	tripKm     前のタンクで走った距離
//	tripKmpl   前のタンクの平均燃費 (メーターの積算)。0 = 不明
//	fullToFull 満タンから満タンへの給油か
//	lastEco    1 つ前の給油のときに出した燃費。0 = 無い
//
// 満タンから満タンなら、入った量は前のタンクで使った量に等しい。燃料計の跳躍と
// 使った量は別々に外れるので、平均すると外れが小さくなる。レシートとの差:
//
//	                                検出器の値 (8 回)     ログの末尾行 (10 回)
//	                                 平均    最大          平均    最大
//	燃料計の跳躍 × LitersPerPoint     0.95L   1.62L         1.17L   2.89L
//	使った量 (メーターの積算)          1.29L   3.81L         1.30L   3.81L
//	2 つの平均                       0.81L   2.46L         0.62L   1.44L
//
// 2026-09-10〜10-18 の給油。車で出る値に近いのは検出器のほう (9/25 は検出器の
// 値を控えていない)。右は refuel.go の表の before / after で引き直した値。
// 平均のずれはどちらでも縮むが、縮み方は跳躍の取り方で変わるので、
// 「だいたい 1L、外れると 2.5L」と見ておくこと。
//
// このとき燃費も「距離 ÷ 入った量」で出す。画面に 3 つ並ぶので、割り算が
// 合わないと誤りに見えるうえ、分母の外れが小さいぶんレシートの燃費に近い。
// 満タンでない給油では、入った量と使った量に関係が無いので積算の燃費を使う。
func calcResult(jumpPt, tripKm, tripKmpl float64, fullToFull bool, lastEco float64) Result {
	r := Result{AmountL: jumpPt * LitersPerPoint, EcoKmpl: tripKmpl}
	if fullToFull && tripKm > 0 && tripKmpl > 0 {
		used := tripKm / tripKmpl
		if math.Abs(used-r.AmountL) <= maxEstimateGapL {
			r.AmountL = (r.AmountL + used) / 2
			r.EcoKmpl = tripKm / r.AmountL
		}
	}
	if lastEco > 0 && r.EcoKmpl > 0 {
		diff := r.EcoKmpl - lastEco
		r.EcoDiffKmpl = &diff
	}
	return r
}
