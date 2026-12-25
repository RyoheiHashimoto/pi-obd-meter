// ============================================================
// 給油ダイアログ (#120) — 給油の結果を停車中に見せる
// ============================================================
//
// 自動で検出した給油の結果を、画面いっぱいに 4 行で出す (2026-12-25 に作り直した。
// それまでは「検出 → 記録 → トリップリセット」の進み具合だけだった)。
//   FUEL      入った量の推定 (internal/fuel/result.go)
//   ECONOMY   前のタンクの燃費。満タンから満タンなら 距離 ÷ 入った量
//   VS LAST   その前のタンクとの燃費の差。比べる相手が無い最初の 1 回は --
//   DISTANCE  前のタンクで走った距離
// 右上は FULL (満タン) / PARTIAL (途中で止めた) と、GAS に記録できたか
// (SENDING = 送っている途中・WiFi 待ち、SAVED = 記録できた)。入力は無い。
//
// d.refuel が届いている間だけ出す。出す・引っ込める判断は Go 側 (refuel_ui.go) で、
// 走り出したとき・終わって 20 秒たったときに届かなくなる。出入りの動きは CSS の
// transition で、.is-in / .is-out を付け替えるだけ。
//
// pointer-events を持たせないので、画面3秒長押しのキオスク終了は
// ダイアログが出ていても今までどおり効く。

const STAGE_RECORDED = 2;

const ROW_DELAY_MS = 500;   // 最初の行が出るまで (meter.css の .refuel-row と同じ)
const ROW_STEP_MS = 320;    // 行ごとのずれ (同上)
const COUNT_MS = 600;       // 数字が 0 から上がりきるまで
const OUT_MS = 650;         // 消える動きの長さ。過ぎたら要素ごと隠す

const ROWS = [
  { key: 'fuel', label: 'FUEL', unit: 'L', digits: 1 },
  { key: 'eco', label: 'ECONOMY', unit: 'km/L', digits: 2 },
  { key: 'diff', label: 'VS LAST', unit: 'km/L', digits: 2 },
  { key: 'dist', label: 'DISTANCE', unit: 'km', digits: 1 },
];

let el = null;        // { root, level, save, saveText, rows: [{ val, arrow, num }] }
let shown = false;
let startedAt = 0;    // 出し始めた時刻 (数字を上げる基準)
let values = {};      // 行ごとの値。null は「無い」
let raf = 0;
let hideTimer = 0;

function div(cls, parent, text) {
  const n = document.createElement('div');
  n.className = cls;
  if (text) n.textContent = text;
  if (parent) parent.appendChild(n);
  return n;
}

// createRefuelDialog はダイアログの DOM を1度だけ作る（初期状態は非表示）。
export function createRefuelDialog(parent) {
  const root = div('refuel', parent || document.body);
  root.hidden = true;

  const banner = div('refuel-banner', root);
  div('refuel-title', banner, 'REFUELED');

  const status = div('refuel-status', root);
  const level = div('refuel-level', status);
  const save = div('refuel-save', status);
  div('refuel-save-dot', save);
  const saveText = document.createElement('span');
  save.appendChild(saveText);

  const rows = ROWS.map((r) => {
    const row = div(`refuel-row is-${r.key}`, root);
    div('refuel-label', row, r.label);
    const val = div('refuel-val', row);
    // ▲▼ は数字の書体に字が無いので、CSS の三角で描く
    const arrow = r.key === 'diff' ? div('refuel-arrow', val) : null;
    const num = document.createElement('span');
    val.appendChild(num);
    div('refuel-unit', row, r.unit);
    return { val, arrow, num };
  });

  el = { root, level, save, saveText, rows };
  return el;
}

// 0 以下は「分からない」なので出さない
const known = (v) => (v > 0 ? v : null);

function paintNumbers(now) {
  let running = false;
  ROWS.forEach((r, i) => {
    const v = values[r.key];
    const num = el.rows[i].num;
    if (v === null) {
      num.textContent = '--';
      return;
    }
    const t = Math.max(0, Math.min(1, (now - startedAt - ROW_DELAY_MS - i * ROW_STEP_MS) / COUNT_MS));
    if (t < 1) running = true;
    num.textContent = (Math.abs(v) * (1 - (1 - t) ** 3)).toFixed(r.digits);
  });
  raf = running && shown ? requestAnimationFrame(paintNumbers) : 0;
}

function show() {
  clearTimeout(hideTimer);
  shown = true;
  el.root.hidden = false;
  el.root.classList.remove('is-out', 'is-in');
  void el.root.offsetWidth; // 出る前の位置を確定させてから動かす
  el.root.classList.add('is-in');
  startedAt = performance.now();
}

function hide(now) {
  // 消える動きの途中でも、now なら打ち切って隠す
  if (!shown && !(now && !el.root.hidden)) return;
  shown = false;
  cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(hideTimer);
  if (now) {
    el.root.hidden = true;
    return;
  }
  el.root.classList.add('is-out');
  hideTimer = setTimeout(() => { el.root.hidden = true; }, OUT_MS);
}

// updateRefuelDialog はリアルタイムデータを受けて表示を更新する。
// d.refuel が無ければ引っ込める（走行中・検出なし・表示期限切れ）。
export function updateRefuelDialog(d) {
  if (!el) return;
  const r = d && d.refuel;
  if (!r || d.obd_connected === false) {
    // ACC OFF では画面全体が消えていくので、動かさずに引っ込める
    hide(!!d && d.obd_connected === false);
    return;
  }

  el.level.textContent = r.full_tank ? 'FULL' : 'PARTIAL';
  el.level.className = `refuel-level ${r.full_tank ? 'is-full' : 'is-partial'}`;
  const saved = (r.stage || 0) >= STAGE_RECORDED;
  el.saveText.textContent = saved ? 'SAVED' : 'SENDING';
  el.save.className = `refuel-save ${saved ? 'is-saved' : 'is-sending'}`;

  const diff = typeof r.eco_diff_kmpl === 'number' ? r.eco_diff_kmpl : null;
  values = { fuel: known(r.amount_l), eco: known(r.prev_eco_kmpl), diff, dist: known(r.prev_trip_km) };
  // 表示は小数 2 桁なので、0.00 になる差には矢印も色も付けない
  const dir = diff === null || Math.abs(diff) < 0.005 ? 'is-flat' : diff > 0 ? 'is-up' : 'is-down';
  el.rows[2].val.className = `refuel-val ${dir}`;

  if (!shown) show();
  if (!raf) paintNumbers(performance.now());
}
