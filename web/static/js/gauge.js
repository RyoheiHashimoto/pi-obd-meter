// ============================================================
// Speed Gauge — SVGアークゲージ + ArcAnimator + 60fps補間
// ============================================================

const DEG_TO_RAD = Math.PI / 180;
const ARC_START = -135;
const ARC_END = 135;
const ARC_SWEEP = 270;
const THROTTLE_R_OFFSET = 84;
const RPM_R_OFFSET = 24; // 速度アークの外側

const LERP_SPEED = 0.35;
const LERP_THRESHOLD = 0.05;
const LERP_STOP = 0.01;

// 計器の色。速度・回転の段階の色と、下のグラデーションの両方がここから取る。
const RED = '#f44336';
const ORANGE = '#ff9800';
const YELLOW = '#ffeb3b';
const LIME = '#76ff03';    // 黄緑
const GREEN = '#69f0ae';
const CYAN = '#26c6da';    // 水色
const BLUE = '#42a5f5';

// スロットル・バキューム・瞬間燃費・ECO 行のグラデーション (2026-12-25)。
// 速度計の 7 色を順に通る。それまでは hsl(色相, 100%, 55%) で、色相は近くても鮮やかさと
// 明るさが速度計と違い、青 (#1a8cff と #42a5f5)・水色・緑が別の色に見えていた。
//   引数は 0 (赤) 〜 HUE_MAX (青) の目盛り。7 色は等間隔 (35 ごと) に置く。瞬間燃費では
//   5 km/L で 1 色になる (0 赤・5 橙・10 黄・15 黄緑・20 緑・25 水色・30 青)。
//   12/25 の朝に入れたときは元の色相に合わせて 0/30/60/90/150/180/210 に置いていて、
//   黄緑〜緑だけ間隔が 2 倍あり、踏んでいる時間の 45% が黄緑か緑だった
export const HUE_MAX = 210;
const RAMP = [RED, ORANGE, YELLOW, LIME, GREEN, CYAN, BLUE]
  .map((c, n, all) => [n * HUE_MAX / (all.length - 1), [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))]);
const RAMP_DIM = [38, 38, 38]; // dim = 0 のときの色 (ほぼ消えた灰色)

// hue の色を返す。dim (0〜1) を渡すと、灰色からその色まで混ぜる。
export function rampColor(hue, dim = 1) {
  const h = Math.max(0, Math.min(HUE_MAX, hue));
  let i = 1;
  while (i < RAMP.length - 1 && h > RAMP[i][0]) i++;
  const [h0, c0] = RAMP[i - 1];
  const [h1, c1] = RAMP[i];
  const t = (h - h0) / (h1 - h0);
  const rgb = c0.map((v, k) => {
    const full = v + (c1[k] - v) * t;
    return Math.round(RAMP_DIM[k] + (full - RAMP_DIM[k]) * dim);
  });
  return `rgb(${rgb.join(', ')})`;
}

let thrIdleBaseline = 11.5;
let thrMaxPct = 78;

// 極座標→直交座標（12時=0°、時計回り正）
function polarToXY(cx, cy, r, deg) {
  const rad = deg * DEG_TO_RAD;
  return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
}

// SVGアークパス文字列を生成（角度 s→e）
function arcPath(cx, cy, r, s, e) {
  if (Math.abs(e - s) < 0.3) return '';
  const [x1, y1] = polarToXY(cx, cy, r, s);
  const [x2, y2] = polarToXY(cx, cy, r, e);
  const lg = Math.abs(e - s) > 180 ? 1 : 0;
  return `M${x1.toFixed(1)},${y1.toFixed(1)}A${r},${r},0,${lg},1,${x2.toFixed(1)},${y2.toFixed(1)}`;
}

// SVG要素を生成して親に追加
function svgEl(parent, tag, attrs) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}

// グロー: SVG <use> で同じパスを幅広・半透明で下敷き (fake bloom)
// feGaussianBlur より遥かに軽く、Pi 4 WPE でも 60fps 維持可能
// 全 bloom を clone 方式 (SVG <use> は stroke-width を main から継承するため幅広グローが作れない)
// 針 (transform-origin 持ち): clone + transform transition で残像追従
// arc (path): clone、d は setAttribute hook で即時同期 (lag なし、幅広静的グロー)
function createBloom(parent, tag, attrs, bloomExtra = 12, bloomOpacity = 0.28) {
  const sw = parseFloat(attrs['stroke-width'] || '1');
  const bloomAttrs = { ...attrs, 'stroke-width': sw + bloomExtra, opacity: bloomOpacity };
  // 塗りつぶしあり (rect 等) の場合、bloom は stroke-only halo にして fill 重ねを防ぐ
  if (attrs.fill && attrs.fill !== 'none') bloomAttrs.fill = 'none';
  const bloom = svgEl(parent, tag, bloomAttrs);
  const main = svgEl(parent, tag, attrs);
  main._bloom = bloom;
  // 針だけ残像用 transform transition を適用 (arc は d 同期のみで即時)
  if (attrs['transform-origin']) {
    bloom.style.transition = 'transform 0.6s cubic-bezier(0.18, 0.89, 0.32, 1.15)';
  }
  // main の d / stroke / fill 変更を bloom に即時同期
  const origSet = main.setAttribute.bind(main);
  main.setAttribute = (k, v) => {
    origSet(k, v);
    if (k === 'd' || k === 'stroke' || k === 'fill') bloom.setAttribute(k, v);
  };
  return main;
}
// 針 rotate ヘルパー: main と bloom 両方に transform 適用
function rotateWithBloom(el, transformStr) {
  el.style.transform = transformStr;
  if (el._bloom) el._bloom.style.transform = transformStr;
}

// テキスト用 bloom: 同じ text 要素を stroke 付きで下敷きに
function bloomText(textEl, strokeWidth = 3, opacity = 0.4) {
  const bloom = textEl.cloneNode(true);
  bloom.removeAttribute('id');
  const c = textEl.getAttribute('fill') || '#fff';
  bloom.setAttribute('fill', c);
  bloom.setAttribute('stroke', c);
  bloom.setAttribute('stroke-width', strokeWidth);
  bloom.setAttribute('stroke-linejoin', 'round');
  bloom.setAttribute('opacity', opacity);
  textEl.parentNode.insertBefore(bloom, textEl);
  textEl._bloom = bloom;
  // fill 変更を bloom に同期
  const origSet = textEl.setAttribute.bind(textEl);
  textEl.setAttribute = (k, v) => {
    origSet(k, v);
    if (k === 'fill') { bloom.setAttribute('fill', v); bloom.setAttribute('stroke', v); }
  };
  // textContent 変更を bloom に同期 (MutationObserver)
  new MutationObserver(() => { bloom.textContent = textEl.textContent; })
    .observe(textEl, { childList: true, characterData: true, subtree: true });
  return textEl;
}
// 後方互換 stub (既存コード用)
function applyGlow(_el, _color, _strength) { /* no-op (use bloom is declarative) */ }
function removeGlow(_el) { /* no-op */ }

// オフセット影 (SVG text 用、CSS text-shadow は WebKit 未対応)
// 同じ text 要素を dx/dy オフセット + 暗色で下敷きに複製
export function addOffsetShadow(textEl, dx = 2, dy = 3, color = 'rgba(0,0,0,0.6)') {
  const sh = textEl.cloneNode(true);
  sh.removeAttribute('id');
  sh.setAttribute('x', parseFloat(textEl.getAttribute('x')) + dx);
  sh.setAttribute('y', parseFloat(textEl.getAttribute('y')) + dy);
  sh.setAttribute('fill', color);
  sh.removeAttribute('stroke');
  sh.style.pointerEvents = 'none';
  textEl.parentNode.insertBefore(sh, textEl);
  // textContent 同期
  new MutationObserver(() => { sh.textContent = textEl.textContent; })
    .observe(textEl, { childList: true, characterData: true, subtree: true });
  return textEl;
}

// 速度→ゲージ色（ZJ-VE / DYデミオ実用域に合わせた8段階）
export function speedColor(v) {
  if (v >= 130) return RED;
  if (v >= 120) return ORANGE;
  if (v >= 100) return YELLOW;
  if (v >= 80)  return LIME;   // 高速
  if (v >= 60)  return GREEN;  // 巡航
  if (v >= 30)  return CYAN;   // 市街地
  if (v >= 10)  return BLUE;   // 低速
  return '#78909c'; // 停車・非アクティブ
}

// 立体トラック描画（SVG radialGradient で内暗→中明→外暗）
let trackGradCount = 0;
function createGradientTrack(svg, cx, cy, r, strokeW, startDeg, endDeg, innerCol, midCol, outerCol) {
  const id = `trkGrad${trackGradCount++}`;
  let defs = svg.querySelector('defs');
  if (!defs) { defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); svg.insertBefore(defs, svg.firstChild); }
  const grad = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  grad.setAttribute('id', id);
  grad.setAttribute('cx', cx); grad.setAttribute('cy', cy);
  grad.setAttribute('r', r + strokeW / 2);
  grad.setAttribute('gradientUnits', 'userSpaceOnUse');
  const innerR = (r - strokeW / 2) / (r + strokeW / 2);
  [
    [innerR.toFixed(3), innerCol],
    [((innerR + 1) / 2).toFixed(3), midCol],
    ['1', outerCol],
  ].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    grad.appendChild(s);
  });
  defs.appendChild(grad);
  return svgEl(svg, 'path', { d: arcPath(cx, cy, r, startDeg, endDeg), fill: 'none', stroke: `url(#${id})`, 'stroke-width': strokeW, 'stroke-linecap': 'round' });
}

// --- ArcAnimator: アーク LERP アニメーション ---
// value → percentage → angle → arcPath → rampColor → glow の流れで描画する。
class ArcAnimator {
  constructor({ cx, cy, r, maxVal, lerpSpeed, arcEl, offColor, activeThreshold, labelEl, readoutVal, readoutUnit, formatVal, dimZone }) {
    this.cx = cx;
    this.cy = cy;
    this.r = r;
    this.maxVal = maxVal;
    this.lerpSpeed = lerpSpeed;
    this.arcEl = arcEl;
    this.offColor = offColor || '#222';
    this.activeThreshold = activeThreshold ?? 0.5;
    this.labelEl = labelEl || null;
    this.readoutVal = readoutVal || null;
    this.readoutUnit = readoutUnit || null;
    this.formatVal = formatVal || (v => String(Math.round(v)));
    this.dimZone = dimZone || 0; // pct がこの値以下で暗→明グラデーション
    this.cur = 0;
    this.tgt = 0;
    this.rafId = 0;
    this._lerp = this._lerp.bind(this);
  }

  update(value) {
    this.tgt = value;
    if (!this.rafId) this.rafId = requestAnimationFrame(this._lerp);
  }

  _lerp() {
    const delta = this.tgt - this.cur;
    this.cur = Math.abs(delta) > LERP_THRESHOLD ? this.cur + delta * this.lerpSpeed : this.tgt;
    const pct = Math.max(0, Math.min(100, this.cur / this.maxVal * 100));
    const angle = ARC_START + (pct / 100) * ARC_SWEEP;
    this.arcEl.setAttribute('d', pct > 0.5 ? arcPath(this.cx, this.cy, this.r, ARC_START, angle) : '');
    const hue = HUE_MAX - (pct / 100) * HUE_MAX;
    const active = this.cur > this.activeThreshold;
    let col;
    if (!active) {
      col = this.offColor;
    } else if (this.dimZone > 0 && pct < this.dimZone) {
      col = rampColor(hue, pct / this.dimZone); // 灰色 → 本来の色
    } else {
      col = rampColor(hue);
    }
    this.arcEl.setAttribute('stroke', col);
    applyGlow(this.arcEl, col);
    if (this.labelEl) {
      this.labelEl.setAttribute('fill', col);
      if (active && (!this.dimZone || pct >= this.dimZone)) applyGlow(this.labelEl, col, 'mid');
      else removeGlow(this.labelEl);
    }
    if (this.readoutVal) {
      const rdCol = active ? col : '#333';
      this.readoutVal.setAttribute('fill', rdCol);
      this.readoutUnit.setAttribute('fill', rdCol);
      this.readoutVal.textContent = active ? this.formatVal(this.cur) : '--';
    }
    this.rafId = Math.abs(this.cur - this.tgt) > LERP_STOP ? requestAnimationFrame(this._lerp) : 0;
  }
}


// --- ギアポジション表示 ---
let gearEl, gearSubEl, holdLabelEl, lockLabelEl;

// TCC ロック率の閾値: 95% 以上は完全ロック(緑)、未満はスリップロック(青)
// median ≈ 97% (車両固有の設計スリップ。タイヤ周長や減速比の補正は不要)
const TCC_FULL_LOCK_THRESHOLD = 95;

export function updateGear(gear, range, hold, tcLocked, tccLockPct, shifting) {
  if (!gearEl) return;
  const color = range === 'P' ? '#ffffff' : range === 'R' ? '#ff9800' : range === 'N' ? '#ffffff' : hold ? '#fdd835' : '#69f0ae';

  // 右上: ギア番号
  if (range === 'P' || range === 'N' || range === 'R') {
    gearEl.textContent = '--';
  } else if (gear >= 1 && gear <= 4) {
    gearEl.textContent = String(gear);
  } else {
    gearEl.textContent = '--';
  }
  gearEl.setAttribute('fill', color);
  applyGlow(gearEl, color, 'strong');
  gearEl._box.setAttribute('stroke', color);

  // 変速中 (目標ギア≠実ギア) は数字だけ点滅させる。枠は動かさない。
  // LOCK のスリップ点滅と同じキーフレームを使う。bloom は clone なので
  // class を継承しない。両方に付ける。
  const gearBlink = !!shifting && gearEl.textContent !== '--';
  gearEl.classList.toggle('gear-shift-blink', gearBlink);
  if (gearEl._bloom) gearEl._bloom.classList.toggle('gear-shift-blink', gearBlink);

  // 左上: レンジ
  gearSubEl.textContent = range || '';
  gearSubEl.setAttribute('fill', color);
  applyGlow(gearSubEl, color, 'strong');
  gearSubEl._box.setAttribute('stroke', color);

  // HOLD label
  if (holdLabelEl) {
    holdLabelEl.setAttribute('fill', hold ? '#fdd835' : '#333');
    if (hold) applyGlow(holdLabelEl, '#fdd835', 'strong'); else removeGlow(holdLabelEl);
  }
  // LOCK label: OFF=灰 / ロック中=緑 (スリップ時は点滅)
  if (lockLabelEl) {
    const lockColor = tcLocked ? '#69f0ae' : '#333';
    const isSlip = tcLocked && tccLockPct != null && tccLockPct < TCC_FULL_LOCK_THRESHOLD;
    lockLabelEl.setAttribute('fill', lockColor);
    if (tcLocked) applyGlow(lockLabelEl, lockColor, 'strong'); else removeGlow(lockLabelEl);
    lockLabelEl.classList.toggle('lock-slip-blink', isSlip);
    if (lockLabelEl._bloom) lockLabelEl._bloom.classList.toggle('lock-slip-blink', isSlip);
  }
}

// --- RPM色: 回転数に応じた色 ---
// 1,000rpm ごと。3,000 台だけ、トルクの山 (ZJ-VE 124Nm/3500rpm) で 2 つに分ける。
// 走行時間の 14% を占める 3,000〜3,499 は 4 速の高速巡航 (107〜124km/h) で、
// 3,500〜3,999 (2%) は踏んで加速しているとき。色で見分けられるようにする。
//
// 赤は 6,000rpm (最大出力 91PS/6000rpm) から。1 速を 6,000rpm 付近まで使って
// 2 速に上げる走り方で、5,000〜6,200rpm は馬力がまだ伸びている。以前は 5,000rpm
// から赤で、伸びている途中で赤になっていた (2026-10-14、docs/vehicle-baseline.md)。
export function rpmColor(rpm) {
  if (rpm >= 6000) return '#f44336';  // 赤（切り替えどき）
  if (rpm >= 5000) return '#ff9800';  // 橙
  if (rpm >= 4000) return '#fdd835';  // 黄
  if (rpm >= 3500) return '#76ff03';  // 黄緑（トルクの山から上）
  if (rpm >= 3000) return '#69f0ae';  // 緑（高速巡航）
  if (rpm >= 2000) return '#26c6da';  // 水色（通常走行）
  if (rpm >= 1000) return '#42a5f5';  // 青
  return '#78909c';                    // 非アクティブ・アイドル
}

// --- RPM アニメーター ---
const RPM_MAX = 8000;

// --- スロットル アニメーター ---
let thrAnimator;

export function setThrottleIdleBaseline(val) { thrIdleBaseline = val; }
export function setThrottleMaxPct(val) { thrMaxPct = val; }

export function updateThrottle(pct) {
  const range = thrMaxPct - thrIdleBaseline;
  const normalized = range > 0 ? Math.min(100, Math.max(0, (pct - thrIdleBaseline) / range * 100)) : 0;
  thrAnimator.update(normalized);
}

// --- 水温・AT 油温 (速度ゲージの下、km/h の下の段) ---
//
// 車のメーターに出ていない 2 つの温度を、アイコンと数字で出す (2027-01-01)。
// ふだんは緑で、外れたときだけ色が変わる。水温は今の画面でここにしか出ていない。
//   水温     coldMax 未満 青 / hotYellow 未満 緑 / hotRed 未満 黄 / それ以上 赤
//   AT 油温  atfYellow 未満 緑 / atfOrange 未満 黄 / atfRed 未満 橙 / それ以上 赤
//
// 境目は /api/config から届く (setTempThresholds)。下の既定値は api.go と同じ。
//   水温 55℃: 減速時の燃料カットが出始めるあたり。冷えた始動のときだけ青くする
//            (60〜80℃ を水色にした版は、温かい再始動でも毎回色が付いて不評だった)
//   水温 100 / 105℃: 8〜10 月の 134 時間で 100℃ 以上は 0.16%、最高は 101℃
//   AT 油温 105 / 110 / 115℃: 30 秒以上続いた走行が 8 本 / 3 本 / 1 本 (355 本中)。
//            黄は「負荷の高い走りが続いている」の合図。100℃ は正常の上の端で、数分
//            届いただけの走行まで黄になる。120℃ は一度も届いておらず、赤が出ない
//
// 2026-12-31 は THROTTLE の文字の左右に「COLD」「ATF」の文字ランプを置いていた。
// 点くまで何も分からないので数字にし、場所を空けるために THROTTLE の文字は外した
// (内側のアークの色と同じに変わるだけで、アークに無い情報を出していなかった)。
const TEMP_UNKNOWN = '#333';    // 値がまだ無いとき。HOLD / LOCK の消灯と同じ暗い灰色
const TEMP_HYST_C = 2;          // 境目でちらつかないよう、下がる側は 2℃ 余分に待つ
const COOLANT_COLORS = [BLUE, GREEN, YELLOW, RED];
const ATF_COLORS = [GREEN, YELLOW, ORANGE, RED];
let tempTh = { coldMax: 55, hotYellow: 100, hotRed: 105, atfYellow: 105, atfOrange: 110, atfRed: 115 };
let coolantView = null;
let atfView = null;
let coolantLevel = null; // null = まだ決めていない (次の値で段をそのまま決める)
let atfLevel = null;
let coolantSeen = false;

export function setTempThresholds(th) {
  for (const k of Object.keys(tempTh)) {
    if (th && th[k] > 0) tempTh[k] = th[k];
  }
  coolantLevel = null;
  atfLevel = null;
}

// 値 v が bounds (昇順) のいくつ目の区間にいるかを返す。0 = いちばん下。
// prev に前回の段を渡すと、上がる側は境目ちょうどで、下がる側は hyst だけ
// 余分に下がってから段を移す。prev が null なら値だけで決める。
export function tempLevel(prev, v, bounds, hyst = TEMP_HYST_C) {
  let lv = prev == null ? 0 : prev;
  while (lv < bounds.length && v >= bounds[lv]) lv++;
  if (prev == null) return lv;
  while (lv > 0 && v < bounds[lv - 1] - hyst) lv--;
  return lv;
}

// アイコンの絵 (24x24 の枠に線で描く)。extra は光のにじみ用に線を太らせる量。
//   水温: 温度計と波。AT 油温: 歯車の中に温度計
const TEMP_ICONS = {
  coolant: {
    box: [1.2, 22.5, 0.1, 23.9], // 絵の中身が占める範囲 (上, 下, 左, 右)
    draw(g, extra) {
      const line = (d, w) => svgEl(g, 'path', { d, fill: 'none', 'stroke-width': w + extra, 'stroke-linecap': 'round' });
      line('M10 2.5V14', 2.6);
      line('M12.6 4.2h4M12.6 7.6h4M12.6 11h4', 1.9);
      line('M1 17.2q1.6-1.6 3.2 0t2.4.4M13.4 17.6q1.4.8 2.8-.4t3.2 0t3.2 0', 1.8);
      line('M1 21.6q2.75-2.2 5.5 0t5.5 0t5.5 0t5.5 0', 1.8);
      svgEl(g, 'circle', { cx: 10, cy: 16.2, r: 2.7 + extra / 2, stroke: 'none' });
    },
  },
  atf: {
    box: [1, 23, 1, 23],
    grow: 1.15, // 丸い歯車は、同じ高さだと温度計より小さく見える。少しだけ大きくする
    draw(g, extra) {
      svgEl(g, 'circle', { cx: 12, cy: 12, r: 7.6, fill: 'none', 'stroke-width': 2 + extra });
      for (let i = 0; i < 8; i++) {
        const c = Math.cos(i * Math.PI / 4), s = Math.sin(i * Math.PI / 4);
        svgEl(g, 'line', { x1: 12 + 8.2 * c, y1: 12 + 8.2 * s, x2: 12 + 11 * c, y2: 12 + 11 * s, 'stroke-width': 3.4 + extra });
      }
      svgEl(g, 'path', { d: 'M12 7.2V12.6', fill: 'none', 'stroke-width': 2 + extra, 'stroke-linecap': 'round' });
      svgEl(g, 'circle', { cx: 12, cy: 14.6, r: 2.1 + extra / 2, stroke: 'none' });
    },
  },
};

const TEMP_FONT = 30;       // 数字の大きさ
export const TEMP_DIGIT_H = 21.5;  // その大きさでの数字の高さ。アイコンをこの高さにそろえる
const TEMP_CHAR_W = 16.25;  // その大きさでの 1 文字の幅 (等幅)
const TEMP_GAP = 7;         // アイコンと数字のすき間
const TEMP_SEP = 28;        // 水温と AT 油温の間 (22 だと 2 つがひとかたまりに見えた)
let tempCx = 0;             // 2 つ合わせた並びの左右の中心
let tempY = 0;              // 上下の中心

// アイコン 1 つと数字 1 つを作る。位置は layoutTemps が決める。
function createTempView(svg, kind) {
  const { box, draw, grow = 1 } = TEMP_ICONS[kind];
  const scale = TEMP_DIGIT_H * grow / (box[1] - box[0]);
  // 線の色は g の stroke / fill を子が受け継ぐ。下敷き (にじみ) と本体の 2 枚重ね。
  // acc-dim で、起動中と OBD 未接続のあいだは文字と一緒に消える。
  const icon = svgEl(svg, 'g', { class: 'acc-dim', stroke: TEMP_UNKNOWN, fill: TEMP_UNKNOWN });
  draw(svgEl(icon, 'g', { opacity: 0.35 }), 1.6);
  draw(svgEl(icon, 'g', {}), 0);
  // .g-unit は CSS で中央そろえ。数字は左そろえで置きたいので style で上書きする。
  const text = svgEl(svg, 'text', { x: 0, y: tempY + TEMP_DIGIT_H / 2, class: 'g-unit', fill: TEMP_UNKNOWN, 'font-size': TEMP_FONT });
  text.style.textAnchor = 'start';
  text.textContent = '--°';
  bloomText(text, 2.5, 0.4);
  if (text._bloom) text._bloom.style.textAnchor = 'start';
  return { icon, text, box, scale, iconW: (box[3] - box[2]) * scale, x: null, color: TEMP_UNKNOWN, label: '--°' };
}

// 2 つを、合わせた幅の真ん中が tempCx に来るように並べる。数字の桁が変わった
// ときに呼ぶ (水温が 3 桁になると、固定の位置では AT 油温のアイコンに届いてしまう)。
function layoutTemps() {
  const views = [coolantView, atfView];
  const widths = views.map((v) => v.iconW + TEMP_GAP + v.label.length * TEMP_CHAR_W);
  let x = tempCx - (widths[0] + TEMP_SEP + widths[1]) / 2;
  views.forEach((v, i) => {
    if (v.x !== x) {
      v.x = x;
      // 上下は、絵の中身の真ん中を数字の真ん中 (tempY) に合わせる
      v.icon.setAttribute('transform', `translate(${x - v.box[2] * v.scale},${tempY - (v.box[0] + v.box[1]) / 2 * v.scale}) scale(${v.scale})`);
      const tx = x + v.iconW + TEMP_GAP;
      v.text.setAttribute('x', tx);
      if (v.text._bloom) v.text._bloom.setAttribute('x', tx); // bloomText が写すのは色だけ
    }
    x += widths[i] + TEMP_SEP;
  });
}

// 毎回の書き込みを避ける (20Hz で呼ばれる)。変わったときだけ DOM に触る。
function setTempView(view, label, color) {
  if (view.label !== label) {
    const relayout = view.label.length !== label.length;
    view.label = label;
    view.text.textContent = label;
    if (relayout) layoutTemps();
  }
  if (view.color !== color) {
    view.color = color;
    view.text.setAttribute('fill', color);
    view.icon.setAttribute('stroke', color);
    view.icon.setAttribute('fill', color);
  }
}

// coolantC: 水温 (℃)、atfC: AT 油温 (℃)、atfValid: AT 油温が読めているか
export function updateTemps(coolantC, atfC, atfValid, obdOn) {
  if (!coolantView || !atfView) return;
  if (!obdOn) {
    coolantLevel = null;
    atfLevel = null;
    coolantSeen = false;
    setTempView(coolantView, '--°', TEMP_UNKNOWN);
    setTempView(atfView, '--°', TEMP_UNKNOWN);
    return;
  }
  // 水温は、最初の値が届くまで 0 と送られてくる。0 以外を一度見るまでは
  // 「分からない」として出さない (暖まった車をかけ直すたびに 0° が青く出るのを
  // 避ける)。ちょうど 0℃ から始動した朝は、1℃ になるまで出ない。
  if (coolantC !== 0 && Number.isFinite(coolantC)) coolantSeen = true;
  if (coolantSeen) {
    coolantLevel = tempLevel(coolantLevel, coolantC, [tempTh.coldMax, tempTh.hotYellow, tempTh.hotRed]);
    setTempView(coolantView, `${Math.round(coolantC)}°`, COOLANT_COLORS[coolantLevel]);
  } else {
    setTempView(coolantView, '--°', TEMP_UNKNOWN);
  }
  if (atfValid && Number.isFinite(atfC)) {
    atfLevel = tempLevel(atfLevel, atfC, [tempTh.atfYellow, tempTh.atfOrange, tempTh.atfRed]);
    setTempView(atfView, `${Math.round(atfC)}°`, ATF_COLORS[atfLevel]);
  } else {
    atfLevel = null;
    setTempView(atfView, '--°', TEMP_UNKNOWN);
  }
}

export function buildSpeedGauge(svgId, cfg) {
  const svg = document.getElementById(svgId);
  const { cx, cy, r, min, max, unit, mj, mn, numSz, tkSz } = cfg;
  const throttleR = r - THROTTLE_R_OFFSET;

  // 速度計中心グラデーション
  let defs = svg.querySelector('defs');
  if (!defs) { defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); svg.insertBefore(defs, svg.firstChild); }
  const spdGrad = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  spdGrad.setAttribute('id', 'spdGlow');
  spdGrad.setAttribute('cx', cx); spdGrad.setAttribute('cy', cy); spdGrad.setAttribute('r', r);
  spdGrad.setAttribute('gradientUnits', 'userSpaceOnUse');
  [['0%', '#3a3a58'], ['50%', '#14141e'], ['100%', '#000000']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    spdGrad.appendChild(s);
  });
  defs.appendChild(spdGrad);

  // === メタリックベゼル (外周金属リング) ===
  // 明るい上→暗い下のグラデーションで「光が上から当たる金属」を表現
  const mkGrad = (id, stops, vertical = true) => {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
    g.setAttribute('id', id);
    g.setAttribute('x1', '0%'); g.setAttribute('y1', vertical ? '0%' : '0%');
    g.setAttribute('x2', vertical ? '0%' : '100%'); g.setAttribute('y2', vertical ? '100%' : '0%');
    stops.forEach(([o, c]) => {
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
      s.setAttribute('offset', o); s.setAttribute('stop-color', c);
      g.appendChild(s);
    });
    defs.appendChild(g);
  };
  mkGrad('bezelOuter', [['0%', '#3a3d44'], ['50%', '#5a5f68'], ['100%', '#4a4d54']]);
  mkGrad('bezelInner', [['0%', '#0a0a0e'], ['50%', '#1c1e24'], ['100%', '#04040a']]);
  // ハブキャップ用 (needle center 用)
  const hubGrad = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  hubGrad.setAttribute('id', 'hubGrad');
  hubGrad.setAttribute('cx', '40%'); hubGrad.setAttribute('cy', '30%'); hubGrad.setAttribute('r', '70%');
  [['0%', '#8a8d94'], ['40%', '#3a3d44'], ['100%', '#0a0a0e']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    hubGrad.appendChild(s);
  });
  defs.appendChild(hubGrad);
  // ガラスハイライト (上部からの光反射)
  const glassGrad = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  glassGrad.setAttribute('id', 'glassHL');
  glassGrad.setAttribute('cx', '35%'); glassGrad.setAttribute('cy', '20%'); glassGrad.setAttribute('r', '60%');
  [['0%', 'rgba(255,255,255,0.22)'], ['55%', 'rgba(255,255,255,0.05)'], ['100%', 'rgba(255,255,255,0)']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    glassGrad.appendChild(s);
  });
  defs.appendChild(glassGrad);
  // ビネット (周辺減光)
  const vigGrad = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  vigGrad.setAttribute('id', 'vignette');
  vigGrad.setAttribute('cx', '50%'); vigGrad.setAttribute('cy', '50%'); vigGrad.setAttribute('r', '55%');
  [['70%', 'rgba(0,0,0,0)'], ['100%', 'rgba(0,0,0,0.85)']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    vigGrad.appendChild(s);
  });
  defs.appendChild(vigGrad);

  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  bg.setAttribute('cx', cx); bg.setAttribute('cy', cy); bg.setAttribute('r', r);
  bg.setAttribute('fill', 'url(#spdGlow)');
  svg.insertBefore(bg, defs.nextSibling);

  // (ベゼル一時無効化)

  // 同心円ガイドライン（階層感）
  svgEl(svg, 'path', { d: arcPath(cx, cy, 200, ARC_START, ARC_END), fill: 'none', stroke: '#1a1a24', 'stroke-width': 1 });
  svgEl(svg, 'path', { d: arcPath(cx, cy, 175, ARC_START, ARC_END), fill: 'none', stroke: '#1a1a24', 'stroke-width': 1 });

  // === 外側: 速度 (km/h) アーク ===
  const outerR = r + RPM_R_OFFSET;
  createGradientTrack(svg, cx, cy, outerR, 12, ARC_START, ARC_END, '#040408', '#3a3a48', '#040408');
  const spdArcEl = createBloom(svg, 'path', { d: '', fill: 'none', stroke: '#555', 'stroke-width': 10, 'stroke-linecap': 'round' }, 8, 0.35);

  // === 中央: RPM トラック + レッドゾーン ===
  createGradientTrack(svg, cx, cy, r, 16, ARC_START, ARC_END, '#040408', '#34344a', '#040408');
  // レッドゾーンの背景帯は置かない。針とアークが 6,000rpm から赤になるので、
  // 6,500 からの帯を重ねると赤が二重になる。実測の最高は 6,461rpm (2026-10-14、
  // 1→2 に上げる瞬間) で、6,500 以上には一度も入っていない。

  // RPM 目盛り (0〜8, ×1000)
  const rpmMj = 8, rpmMn = 5;
  const rpmTotal = rpmMj * rpmMn;
  for (let i = 0; i <= rpmTotal; i++) {
    const a = ARC_START + (i / rpmTotal) * ARC_SWEEP;
    const isMj = i % rpmMn === 0;
    const ri = isMj ? r - 30 : r - 18;
    const ro = r + 4;
    const [x1, y1] = polarToXY(cx, cy, ri, a);
    const [x2, y2] = polarToXY(cx, cy, ro, a);
    svgEl(svg, 'line', { x1, y1, x2, y2, stroke: isMj ? '#aaa' : '#444', 'stroke-width': isMj ? 5 : 2.5 });
    if (isMj) {
      const v = (i / rpmTotal) * (RPM_MAX / 1000); // 0〜8
      const [lx, ly] = polarToXY(cx, cy, r - 54, a);
      const t = svgEl(svg, 'text', { x: lx, y: ly, class: 'tk-lbl', fill: '#fff', 'font-size': tkSz });
      t.textContent = Math.round(v);
    }
  }

  // 目盛り最内端のインナーリング
  const innerRingR = r + 4 - 30;
  createGradientTrack(svg, cx, cy, innerRingR, 10, ARC_START, ARC_END, '#020204', '#333345', '#020204');

  // スロットルトラック
  createGradientTrack(svg, cx, cy, throttleR, 10, ARC_START, ARC_END, '#020204', '#333345', '#020204');
  const thrArcEl = createBloom(svg, 'path', { d: '', fill: 'none', stroke: '#555', 'stroke-width': 8, 'stroke-linecap': 'round' }, 10, 0.3);


  // Shift position (左上、アークの外) — 枠付き
  const rangeX = cx - r - 10;
  const rangeY = 62;
  const boxW = 64, boxH = 62, boxR = 8;
  const rangeBox = createBloom(svg, 'rect', { class: 'acc-dim', x: rangeX - boxW/2, y: rangeY - boxH + 14, width: boxW, height: boxH, rx: boxR, fill: '#000', stroke: '#444', 'stroke-width': 3 }, 6, 0.45);
  gearSubEl = svgEl(svg, 'text', { x: rangeX, y: rangeY, class: 'g-num', fill: '#555', 'font-size': 52, 'text-anchor': 'middle', 'dominant-baseline': 'auto' });
  gearSubEl.textContent = '';
  gearSubEl._box = rangeBox;
  // Gear number (右上、アークの外) — 枠付き
  const gearNumX = cx + r + 2;
  const gearNumY = 62;
  const gearBox = createBloom(svg, 'rect', { class: 'acc-dim', x: gearNumX - boxW/2, y: gearNumY - boxH + 14, width: boxW, height: boxH, rx: boxR, fill: '#000', stroke: '#444', 'stroke-width': 3 }, 6, 0.45);
  gearEl = svgEl(svg, 'text', { x: gearNumX, y: gearNumY, class: 'g-num', fill: '#555', 'font-size': 52, 'text-anchor': 'middle', 'dominant-baseline': 'auto' });
  gearEl._box = gearBox;

  // HOLD label (レンジ枠の下)
  holdLabelEl = svgEl(svg, 'text', { x: rangeX, y: rangeY + boxH - 22, class: 'g-unit', fill: '#333', 'font-size': 24, 'text-anchor': 'middle' });
  holdLabelEl.textContent = 'HOLD';
  // LOCK label (ギア枠の下)
  lockLabelEl = svgEl(svg, 'text', { x: gearNumX, y: gearNumY + boxH - 22, class: 'g-unit', fill: '#333', 'font-size': 24, 'text-anchor': 'middle' });
  lockLabelEl.textContent = 'LOCK';
  gearEl.textContent = '-';
  // テキスト bloom 適用
  bloomText(gearSubEl, 4, 0.35);
  bloomText(gearEl, 4, 0.35);
  bloomText(holdLabelEl, 2.5, 0.4);
  bloomText(lockLabelEl, 2.5, 0.4);

  // RPM Value arc (中央、針と連動)
  const rpmArc = createBloom(svg, 'path', { d: '', fill: 'none', stroke: cfg.color, 'stroke-width': 12, 'stroke-linecap': 'round' }, 10, 0.38);

  // RPM Needle (中央)
  const [nx0, ny0] = polarToXY(cx, cy, r - 24, ARC_START);
  const [tx0, ty0] = polarToXY(cx, cy, -16, ARC_START);
  const nd = createBloom(svg, 'line', { x1: tx0, y1: ty0, x2: nx0, y2: ny0, stroke: cfg.color, 'stroke-width': 6, 'stroke-linecap': 'round', 'transform-origin': `${cx}px ${cy}px` }, 10, 0.3);

  // Center dot
  svgEl(svg, 'circle', { cx, cy, r: 8, fill: '#1a1a22', stroke: '#444', 'stroke-width': 2 });

  // RPM readout (針の上に表示)
  const rpmReadY = cy - Math.round(throttleR / 2) + 5;
  const rpmValEl = svgEl(svg, 'text', { x: cx, y: rpmReadY, class: 'g-num', fill: '#333', 'font-size': 48, 'text-anchor': 'middle' });
  rpmValEl.textContent = '--';
  addOffsetShadow(rpmValEl);
  const rpmUnitEl = svgEl(svg, 'text', { x: cx, y: rpmReadY + 34, class: 'g-unit', fill: '#333', 'font-size': 24, 'text-anchor': 'middle' });
  rpmUnitEl.textContent = 'r/min';

  // RPM 上昇/下降インジケーター (左=▼下降、右=▲上昇)、三角形
  // 配置: 高さ = r/min ラベルの視覚中央、横は数値端より少し外
  const arrowY = rpmReadY + 32;
  const arrowOffsetX = 90;
  // 三角形 20px 幅 (r/min font-size 24 の視覚高に合わせる)
  const TRI_DOWN_D = 'M-10,-8 L10,-8 L0,8 Z';
  const TRI_UP_D   = 'M-10,8  L10,8  L0,-8 Z';
  function createRpmArrow(d, x, y) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'acc-dim');
    g.setAttribute('transform', `translate(${x}, ${y})`);
    function makePath(stroke, sw, fill, opacity) {
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', d);
      p.setAttribute('fill', fill);
      if (stroke) {
        p.setAttribute('stroke', stroke);
        p.setAttribute('stroke-width', String(sw));
        p.setAttribute('stroke-linejoin', 'round');
      }
      if (opacity != null) p.setAttribute('opacity', String(opacity));
      g.appendChild(p);
      return p;
    }
    // 2 段 halo (外側=広く薄く ふわっと / 内側=狭くやや濃く はっきり) + main solid
    const haloOuter = makePath('#333', 16, 'none', 0.20);
    const haloInner = makePath('#333', 6,  'none', 0.50);
    const main      = makePath(null,   0,  '#333', null);
    svg.appendChild(g);
    return { g, main, setColor(c) {
      main.setAttribute('fill', c);
      haloInner.setAttribute('stroke', c);
      haloOuter.setAttribute('stroke', c);
    }};
  }
  const rpmArrowDown = createRpmArrow(TRI_DOWN_D, cx - arrowOffsetX, arrowY);
  const rpmArrowUp   = createRpmArrow(TRI_UP_D,   cx + arrowOffsetX, arrowY);

  // Number display (ドロップシャドウ付き)
  const numY = cy + r * 0.35;
  const nm = svgEl(svg, 'text', { x: cx, y: numY, class: 'g-num', fill: cfg.color, 'font-size': numSz });
  nm.textContent = '0';
  addOffsetShadow(nm);

  // Unit label
  const unitY = numY + numSz * 0.45;
  const ut = svgEl(svg, 'text', { x: cx, y: unitY, class: 'g-unit', fill: '#fff', 'font-size': 28 });
  ut.textContent = unit;

  // 水温・AT 油温 (km/h の下の段)。以前 THROTTLE の文字があった高さ。
  tempCx = cx;
  tempY = unitY + 56;
  coolantView = createTempView(svg, 'coolant');
  atfView = createTempView(svg, 'atf');
  layoutTemps();

  // === ArcAnimator ===
  // スロットル (内側)
  thrAnimator = new ArcAnimator({
    cx, cy, r: throttleR, maxVal: 100, lerpSpeed: 0.4,
    arcEl: thrArcEl, offColor: '#333', activeThreshold: 0.5, dimZone: 5,
  });

  // 速度 外側アーク ArcAnimator (速度色で描画、目盛りなし)
  const spdAnimator = new ArcAnimator({
    cx, cy, r: outerR, maxVal: max, lerpSpeed: 0.4,
    arcEl: spdArcEl, offColor: '#78909c', activeThreshold: 0,
  });
  spdAnimator._lerp = function() {
    const delta = spdAnimator.tgt - spdAnimator.cur;
    spdAnimator.cur = Math.abs(delta) > LERP_THRESHOLD ? spdAnimator.cur + delta * spdAnimator.lerpSpeed : spdAnimator.tgt;
    const pct = Math.max(0, Math.min(100, spdAnimator.cur / spdAnimator.maxVal * 100));
    const angle = ARC_START + (pct / 100) * ARC_SWEEP;
    spdArcEl.setAttribute('d', pct > 0.5 ? arcPath(cx, cy, outerR, ARC_START, angle) : '');
    const active = spdAnimator.cur > spdAnimator.activeThreshold;
    const col = active ? speedColor(spdAnimator.cur) : spdAnimator.offColor;
    spdArcEl.setAttribute('stroke', col);
    // 速度の数値も更新 (大きい数字)
    nm.textContent = cfg.fmt(spdAnimator.cur);
    nm.setAttribute('fill', col);
    spdAnimator.rafId = Math.abs(spdAnimator.cur - spdAnimator.tgt) > LERP_STOP ? requestAnimationFrame(spdAnimator._lerp) : 0;
  };

  // RPM 中央アーク + 針 LERP (RPM色で描画)
  let rpmCur = 0, rpmTgt = 0, rpmRafId = 0;
  // dRPM/dt 追跡: EMA (時定数 0.3s) でシフトショック等の瞬間値を吸収
  let dRpmEma = 0, lastRpmEma = 0, lastRpmEmaTime = 0;
  const D_RPM_TAU = 0.3;          // EMA 時定数 (秒、シフトショック吸収用)
  function updateRpmArrows(rpm, dRpm, speed) {
    const col = rpmColor(rpm);
    const stopped = speed < 0.5;  // 0km/h 相当
    const downOn = !stopped && dRpm < 0;
    const upOn   = !stopped && dRpm > 0;
    rpmArrowDown.setColor(downOn ? col : '#333');
    rpmArrowUp.setColor(upOn ? col : '#333');
  }
  function rpmLerp() {
    const delta = rpmTgt - rpmCur;
    rpmCur = Math.abs(delta) > LERP_THRESHOLD ? rpmCur + delta * LERP_SPEED : rpmTgt;
    const pct = Math.max(0, Math.min(100, rpmCur / RPM_MAX * 100));
    const angle = ARC_START + (pct / 100) * ARC_SWEEP;
    rpmArc.setAttribute('d', pct > 0.5 ? arcPath(cx, cy, r, ARC_START, angle) : '');
    const active = rpmCur > 100;
    const col = active ? rpmColor(rpmCur) : '#78909c';
    rpmArc.setAttribute('stroke', col);
    nd.setAttribute('stroke', col);
    rotateWithBloom(nd, `rotate(${angle - ARC_START}deg)`);
    // RPM 数字
    rpmValEl.textContent = active ? Math.round(rpmCur).toLocaleString() : '--';
    rpmValEl.setAttribute('fill', col);
    rpmUnitEl.setAttribute('fill', '#fff');
    // dRPM/dt EMA → 矢印更新
    const now = performance.now();
    if (lastRpmEmaTime > 0) {
      const dt = Math.min((now - lastRpmEmaTime) / 1000, 0.5);
      if (dt > 0.001) {
        const dRpmInstant = (rpmCur - lastRpmEma) / dt;
        const alpha = 1 - Math.exp(-dt / D_RPM_TAU);
        dRpmEma = dRpmEma + (dRpmInstant - dRpmEma) * alpha;
      }
    }
    lastRpmEma = rpmCur;
    lastRpmEmaTime = now;
    updateRpmArrows(active ? rpmCur : 0, active ? dRpmEma : 0, spdAnimator.cur);
    rpmRafId = Math.abs(rpmCur - rpmTgt) > LERP_STOP ? requestAnimationFrame(rpmLerp) : 0;
    // LERP 終了時は dRPM を 0 に decay させて矢印を非アクティブに
    if (!rpmRafId) {
      dRpmEma = 0;
      updateRpmArrows(active ? rpmCur : 0, 0, spdAnimator.cur);
    }
  }

  // 起動アニメ用 直接アニメーション (LERP なし)
  function setDirect(pct, col) {
    // RPM 中央アーク + 針 (主役)
    const angle = ARC_START + pct * ARC_SWEEP;
    rpmArc.setAttribute('d', pct > 0.001 ? arcPath(cx, cy, r, ARC_START, angle) : '');
    nd.style.transition = 'none';
    if (nd._bloom) nd._bloom.style.transition = 'none';
    rotateWithBloom(nd, `rotate(${angle - ARC_START}deg)`);
    if (col) { nd.setAttribute('stroke', col); rpmArc.setAttribute('stroke', col); }
  }

  function setSpeedDirect(pct, col) {
    // 速度 外側アーク
    const angle = ARC_START + pct * ARC_SWEEP;
    spdArcEl.setAttribute('d', pct > 0.001 ? arcPath(cx, cy, outerR, ARC_START, angle) : '');
    if (col) spdArcEl.setAttribute('stroke', col);
  }

  function setThrDirect(pct, col) {
    const angle = ARC_START + pct * ARC_SWEEP;
    thrArcEl.setAttribute('d', pct > 0.001 ? arcPath(cx, cy, throttleR, ARC_START, angle) : '');
    if (col) thrArcEl.setAttribute('stroke', col);
  }

  function restoreTransition() {
    nd.style.transition = 'transform 0.05s ease-out';
    if (nd._bloom) nd._bloom.style.transition = 'transform 0.8s cubic-bezier(0.18, 0.89, 0.32, 1.15)';
  }

  return {
    // speed: 速度 → 外側アーク + 大数値
    // rpm: RPM → 中央アーク + 針 + RPM 数字
    update(speed, rpm, spdCol, rpmCol) {
      // 速度 (外側アーク + 大数値)
      spdAnimator.update(speed);
      // RPM (中央アーク + 針)
      rpmTgt = rpm;
      if (rpmCol) { nd.setAttribute('stroke', rpmCol); rpmArc.setAttribute('stroke', rpmCol); }
      if (!rpmRafId) rpmRafId = requestAnimationFrame(rpmLerp);
    },
    setDirect, setSpeedDirect, setThrDirect, restoreTransition,
    getElements() { return { nm, rpmValEl, rpmUnitEl }; }
  };
}
