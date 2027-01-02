// ============================================================
// Indicators — 右パネル MAP メーター + 4行インジケーター
// ============================================================

import { addOffsetShadow, rampColor, HUE_MAX, TEMP_DIGIT_H } from './gauge.js';

// SVG filter glow 無効化 (fake bloom で代替)
function setFilter(_el, _v) { /* no-op */ }

// テキスト bloom (stroke で外縁発光)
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
  const origSet = textEl.setAttribute.bind(textEl);
  textEl.setAttribute = (k, v) => {
    origSet(k, v);
    if (k === 'fill') { bloom.setAttribute('fill', v); bloom.setAttribute('stroke', v); }
  };
  new MutationObserver(() => { bloom.textContent = textEl.textContent; })
    .observe(textEl, { childList: true, characterData: true, subtree: true });
  return textEl;
}

// 全 bloom clone 方式 (<use> は stroke-width を継承して幅広にできない)
// 針: transform transition で残像、arc: d 即時同期 (lag なし、幅広静的グロー)
function createBloom(parent, tag, attrs, bloomExtra = 10, bloomOpacity = 0.3) {
  const sw = parseFloat(attrs['stroke-width'] || '1');
  const mkEl = (t, a) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', t);
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, v);
    parent.appendChild(e);
    return e;
  };
  const bloom = mkEl(tag, { ...attrs, 'stroke-width': sw + bloomExtra, opacity: bloomOpacity });
  const main = mkEl(tag, attrs);
  main._bloom = bloom;
  if (attrs['transform-origin']) {
    bloom.style.transition = 'transform 0.6s cubic-bezier(0.18, 0.89, 0.32, 1.15)';
  }
  const origSet = main.setAttribute.bind(main);
  main.setAttribute = (k, v) => {
    origSet(k, v);
    if (k === 'd' || k === 'stroke' || k === 'fill') bloom.setAttribute(k, v);
  };
  return main;
}
function rotateWithBloom(el, t) {
  el.style.transform = t;
  if (el._bloom) el._bloom.style.transform = t;
}

const DEG = Math.PI / 180;
const MG_ARC_START = -135;
const MG_ARC_END = 135;
const MG_ARC_SWEEP = 270;
const MG_LERP = 0.35;
const MG_LERP_TH = 0.05;
const MG_LERP_STOP = 0.01;

// MAP メーター配置
const MAP_CX = 110;
const MAP_CY = 155;
const MAP_R = 125;
// 内側のリング。バキュームのアークを描く (外側は瞬間燃費の点灯式。2026-10-08 に入れ替えた。
// 針の先とバキュームのアークの先がそろい、針とアークが同じものを指すと分かる)
const VAC_INNER_R = MAP_R - 16;
const ARC_W = 10;

// インジケーター配置
const IND_X_ICON = 2;
const IND_X_VAL = 110;  // MAP_CX に合わせる
const IND_X_UNIT = 200;
const IND_Y_START = 305;
const IND_SPACING = 49;

// --- SVG helpers ---
function polar(cx, cy, r, deg) {
  const rad = deg * DEG;
  return [cx + r * Math.sin(rad), cy - r * Math.cos(rad)];
}

function arcPath(cx, cy, r, s, e) {
  if (Math.abs(e - s) < 0.3) return '';
  const [x1, y1] = polar(cx, cy, r, s);
  const [x2, y2] = polar(cx, cy, r, e);
  const lg = Math.abs(e - s) > 180 ? 1 : 0;
  return `M${x1.toFixed(1)},${y1.toFixed(1)}A${r},${r},0,${lg},1,${x2.toFixed(1)},${y2.toFixed(1)}`;
}

function svgEl(parent, tag, attrs) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent.appendChild(e);
  return e;
}

// --- アイコンパス (24x24 viewBox) ---
const ICON_LEAF = 'M0 -12C-5 -4 -7 2 -7 7c0 3 3 6 7 6s7-3 7-6c0-5-2-11-7-19z';
const ICON_ROAD = 'M11 2h2v4h-2zm0 6h2v4h-2zm0 6h2v4h-2zM2 2l4 20h2L5 2zm20 0h-2L16 22h2z';
const ICON_OIL = 'M12 2C12 2 6 10 6 15a6 6 0 0 0 12 0c0-5-6-13-6-13zm0 17a3 3 0 0 1-3-3c0-.5.1-1 .3-1.5.2-.4.8-.3.9.2.1.3.1.6.1.9a1.8 1.8 0 0 0 1.8 1.8c.4 0 .7-.3.6-.7-.3-1.5-1.2-2.8-2.2-3.9-.3-.3 0-.8.4-.6C13.3 12.5 15 14.5 15 16a3 3 0 0 1-3 3z';
// 給油ポンプ (給油までの残距離用)
// 温度計 (ATF 油温)
const ICON_THERMO = 'M12 2a3 3 0 0 0-3 3v8.6a5 5 0 1 0 6 0V5a3 3 0 0 0-3-3zm0 2a1 1 0 0 1 1 1v9.4l.6.4a3 3 0 1 1-3.2 0l.6-.4V5a1 1 0 0 1 1-1zm-.5 3h1v7h-1z';

const ICON_FUELPUMP = 'M19.77 7.23l.01-.01-3.72-3.72L15 4.56l2.11 2.11c-.94.36-1.61 1.26-1.61 2.33 0 1.38 1.12 2.5 2.5 2.5.36 0 .69-.08 1-.21v7.21c0 .55-.45 1-1 1s-1-.45-1-1V14c0-1.1-.9-2-2-2h-1V5c0-1.1-.9-2-2-2H6c-1.1 0-2 .9-2 2v16h10v-7.5h1.5v5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V9c0-.69-.28-1.32-.73-1.77zM12 10H6V5h6v5zm6 0c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1z';
// 立体トラック描画（SVG radialGradient で内暗→中明→外暗）
let trackGradCount = 100;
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

// --- Module state ---
let mapArcEl, mapValEl, mapUnitEl, mapNeedleEl;
let mapCur = 0, mapTgt = 0, mapRaf = 0;
let instValEl, instUnitEl;
let instArcEl, instArcRaf = 0;

let ecoValEl, ecoIconEls;
let rngValEl, rngIconEl;
let tripValEl, tripIconEl;
let oilValEl, oilIconEl, oilLabelEl;
let atfValEl, atfIconEl, atfLabelEl;  // 2画面目(#178)で再利用する

// 閾値（config から設定可能、TEMP 削除後も coolant 関連は保持してダミーで吸収）
let coolantColdMax = 60;
let coolantNormalMax = 100;
let coolantWarningMax = 104;
let ecoGradientMax = 15;  // 2026-12-12 から ECO 行の色には使っていない (ecoHueOf)。config からは今も届く

export function setCoolantThresholds(cold, normal, warning) {
  coolantColdMax = cold;
  coolantNormalMax = normal;
  coolantWarningMax = warning;
}

export function setEcoGradientMax(max) {
  ecoGradientMax = max;
}

// --- MAP meter LERP ---
// バキューム計: mapCur/mapTgt は bar 値 (-1.0 〜 0)
const VAC_MIN = -1.0;
const VAC_MAX = 0;

function lerpMap() {
  const delta = mapTgt - mapCur;
  mapCur = Math.abs(delta) > MG_LERP_TH * 0.01 ? mapCur + delta * MG_LERP : mapTgt;
  // -1.0=左端(0%), 0=右端(100%)
  const pct = Math.max(0, Math.min(100, (mapCur - VAC_MIN) / (VAC_MAX - VAC_MIN) * 100));
  const angle = MG_ARC_START + (pct / 100) * MG_ARC_SWEEP;
  mapArcEl.setAttribute('d', pct > 0.5 ? arcPath(MAP_CX, MAP_CY, VAC_INNER_R, MG_ARC_START, angle) : '');
  rotateWithBloom(mapNeedleEl, `rotate(${angle - MG_ARC_START}deg)`);
  const active = mapCur < 0.01;
  // 色: 0 bar(大気圧/全開)=赤, -1 bar(深い負圧)=青
  const hue = (1 - pct / 100) * HUE_MAX;
  const col = active ? rampColor(hue) : '#333';
  mapArcEl.setAttribute('stroke', col);
  setFilter(mapArcEl, active ? 'url(#glow-strong)' : '');
  mapNeedleEl.setAttribute('stroke', active ? col : '#78909c');
  setFilter(mapNeedleEl, active ? 'url(#glow-strong)' : '');
  mapValEl.setAttribute('fill', active ? col : '#333');
  mapValEl.textContent = active ? mapCur.toFixed(2) : '--';
  mapRaf = Math.abs(mapCur - mapTgt) > MG_LERP_STOP * 0.01 ? requestAnimationFrame(lerpMap) : 0;
}

// --- 瞬間燃費 (バキューム計の中、針の付け根の上) ---
//
// 値は 50 ms ごとに届くが、届いた瞬間燃費をそのまま出すと読めない。
// 直近 0.6 秒の距離と燃料をそれぞれ合計してから割り、数字は 0.6 秒ごとに書き換える。
// 0.6 秒は LOCK・ギアの点滅の周期 (meter.css) にそろえた (2026-10-16 にユーザーと決めた)。
// 外側のリングも 0.6 秒の合計なので、数字とリングは同じ値から動く。
//
// 以前は直近 2 秒の合計を 1 秒ごとに書き換えていた (MIL-STD-1472F 5.14.3.4.1 の
// 「確実に読ませたい数字は毎秒1回より速く更新しない」と、純正 DJ デミオ・ScanGauge の
// 約 2 秒ごとに合わせた)。アクセルを離してから 99.99 になるまでが遅く、LOCK などに
// 比べてもたつく。2026-09-01〜10-14 の走行ログ (232 本、0.2 秒刻み) で表示を再現すると、
//
//	                      離して 99.99 まで  数字が変わる回数 (km/L 表示中)
//	2 秒の合計・1 秒ごと      中央 1.8 秒        1 秒に 0.6 回
//	2 秒の合計・0.6 秒ごと    中央 1.6 秒        1 秒に 1.0 回
//	0.6 秒の合計・0.6 秒ごと  中央 0.6 秒        1 秒に 0.9 回
//
// 遅れの大半は合計する長さから来ている。書き換えだけ 0.6 秒にしても速くならず、
// 合計も 0.6 秒にすると、数字の変わる回数はほぼ同じまま反応が 1 秒速くなる。
//
// 出し分け:
//   fuel_economy = 0  → L/h  (停車・10 km/h 未満。アイドリングでも 0.87 L/h 流れている)
//   それ以外          → km/L (エンブレ判定中 (-1) も含む。99.99 で頭打ち)
//
// エンブレ判定中も "--" にせず、合計にも入れる (2026-10-08 にユーザーと決めた)。
// 判定は吸気圧 30 kPa 未満で決まるので、アクセルを離していても入ったり外れたりする。
// 9月の走行ログでアクセルを離していた 408 分のうち、判定されたのは 55% で、
// 残り 45% は中央値 27 km/L の数字が出ていた。アクセルを1回離す間に "--" と数字が
// 入れ替わる場面が 65% あった。燃料カット中は燃料が 0 なので 99.99 に張り付き、
// 「離すと数字が上がる」一続きの動きになる。市販の燃費計 (テクトム 99.9 km/L、
// ScanGauge 9999 MPG) も燃料カット中は上限に張り付ける。
const INST_WINDOW_MS = 600;   // 数字のために合計する長さ
const INST_TEXT_MS = 600;     // 数字を書き換える間隔
const INST_MIN_MS = 300;      // 合計できた長さがこれ未満なら出さない (始動直後など。リングと同じ)
// 届く間隔がこれより空いたら合計をやり直す。同じ内容の配信は省かれて
// 1秒ごとの heartbeat だけになる (ws_hub.go) ので、それより長くとる。
const INST_GAP_MS = 1500;
const INST_MAX_KML = 99.99;   // 平均燃費と同じ上限

// 色は数字とリングで共通で、リングの点き具合 (0〜1) だけで決める。バキュームと同じく
// 全部点いていれば赤で、減るほど色相を回し、同じ青 (HUE_MAX = 210) で止める (2026-12-24)。
// 10/17〜12/23 は水色 (180) で止めていた。燃料カット中のバキュームのリングが色相 154〜175
// (吸気圧 18〜28 kPa) なので 99.99 のときに 2 本をそろえるためだったが、バキュームも下限は
// 青で、ふだんはそこまで届かないだけなので、端の色の方をそろえた。
//   km/L: 0 で赤 → 30 以上 (99.99 を含む) で青
//   L/h : 1.5 以上で赤 → 0 で青
// 2026-09-01〜10-14 の走行ログ (0.6 秒の合計) で、10/16 の決め方 (km/L は 5 赤 → 20 緑
// → 30 水色、L/h は 0.6 水色 → 0.95 黄 → 1.5 赤) と比べると (10/17 は水色で止めていたときの値)
//                              10/16    10/17
//   走行中に色の名前が変わる回数   0.61     0.53 (1 秒あたり)
//   停車中に色の名前が変わる回数   0.38     0.24
//   走行中にバキュームと色相差 30 未満の時間  64%  76%
// 7 色は 5 km/L ごと (停車中は 0.25 L/h ごと) に並ぶ (gauge.js の RAMP)。全開加速 (4〜5 km/L)
// は橙、踏んでいるときの中央 (11 km/L) は黄。30 km/L 以上の青は 87% がアクセルを離して
// いるとき (8/28〜10/18 の走行ログ、10 km/h 以上の約 69 時間)。停車中は、水温 75℃ 以上で
// エアコン OFF が中央 0.62 L/h で黄緑と緑の間、ON が中央 0.94 L/h で黄、冷えたとき
// (水温 60℃ 未満) が中央 1.24 L/h で橙。
// ECO 行の色は、この瞬間燃費を平均燃費と比べて決める (下の ecoHueOf)。
const INST_HUE_TOP = HUE_MAX;
const instCol = (frac) => rampColor((1 - frac) * INST_HUE_TOP);

// 外側のリングは「燃料の食い方」を 30 個の区切りの点灯数で表す。多いほど・赤いほど食っている。
//   km/L: 点灯数 = 30 - km/L (1 個 = 1 km/L)。30 km/L 以上は 1 個、
//          99.99 (燃料カット中) は 0 個
//   L/h : 点灯数 = L/h ÷ 0.05 (1 個 = 0.05 L/h)。1.5 L/h 以上は 30 個 (振り切り)、
//          0.00 は 0 個 (2026-12-25)。燃料を使っている間は最低 1 個残す
// 消えている区切りが目盛りの代わりになるので、目盛りの線は置かない。
// 振り切りは 2026-09-17〜28 の走行ログ (2秒平均) で決めた。
//   km/L (アクセルを踏んでいる走行中): 中央値 12.0・75% 点 17.9・90% 点 29.8
//   L/h  (10 km/h 未満): 停車の中央値 0.88・99% 点 1.76、低速の 99% 点 2.90
// L/h は 2026-10-17 に 3 から 1.5 に縮めた。3 では停車中に 6〜12 個しか点かず、エアコンの
// 入り切り (中央 0.62 → 0.94 L/h) で 3 個しか変わらなかった。1.5 なら 12 → 19 個。
// 2026-09-01〜10-14 のログ (0.6 秒の合計) で、停車中に 1.5 を超えるのは 1〜2%。発進で踏むと
// 振り切るが、10 km/h を超えて km/L に替わると 3〜5 km/L で 25〜27 個なので、ほぼ続いて見える。
//
// 点灯数と色は 0.6 秒の合計で決める (2026-10-16 から数字も同じ長さ)。同じログで、踏み込んで
// から点灯数が落ち着くまでの中央値は 2 秒で 1.4 秒、0.6 秒で 0.8 秒。0.4 秒にしても
// 0.8 秒のまま。区切りが粗いので、短くしても点灯数の変わる回数は増えない
// (走行中 1 秒に 1.7 回前後。停車中は 0.6 秒で 0.85 回)。
// 増えるときはすぐ点け、減るときは 1 秒に 15 個まで、1 個ずつ消す (一気に消えない)。
const INST_ARC_WINDOW_MS = 600;
const INST_ARC_MIN_MS = 300;     // 合計できた長さがこれ未満なら点灯数を動かさない
const INST_ARC_MAX_KML = 30;
const INST_ARC_MAX_LH = 1.5;
const INST_SEGS = 30;
const INST_SEG_GAP_DEG = 2.2;    // 区切りの隙間 (角度)
const INST_SEG_DOWN_MS = 1000 / 15;
const INST_SEG_DASH = MAP_R * (MG_ARC_SWEEP / INST_SEGS - INST_SEG_GAP_DEG) * DEG;
const INST_SEG_GAP = MAP_R * INST_SEG_GAP_DEG * DEG;
let instSamples = [];         // { t, dt, km, l }
let instLastAt = 0;
let instTextAt = 0;
let instMode = '';
let instLitCur = 0, instLitTgt = 0, instLitCol = '', instLitStepAt = 0;

// 点灯している区切りを1本の点線で描く。消えている区切りと同じ所から始めるので、
// 点線の区切りが重なる
function instSegPath(n) {
  if (n <= 0) return '';
  const s = MG_ARC_START + INST_SEG_GAP_DEG / 2;
  const e = MG_ARC_START + n * (MG_ARC_SWEEP / INST_SEGS) - INST_SEG_GAP_DEG / 2;
  return arcPath(MAP_CX, MAP_CY, MAP_R, s, e);
}

function stepInstArc(now) {
  if (instLitTgt > instLitCur) {
    instLitCur = instLitTgt;
    instLitStepAt = now;
  } else if (instLitTgt < instLitCur && now - instLitStepAt >= INST_SEG_DOWN_MS) {
    instLitCur--;
    instLitStepAt = now;
  }
  instArcEl.setAttribute('d', instSegPath(instLitCur));
  instArcEl.setAttribute('stroke', instLitCol);
  instArcRaf = instLitCur !== instLitTgt ? requestAnimationFrame(stepInstArc) : 0;
}

// バキューム計と同じ色相 (0 bar = 赤, -1 bar = 青)
function vacHueOf(mapKpa) {
  const bar = (mapKpa - 101.3) / 100;
  const pct = Math.max(0, Math.min(100, (bar - VAC_MIN) / (VAC_MAX - VAC_MIN) * 100));
  return (1 - pct / 100) * HUE_MAX;
}

function instSum(from) {
  let ms = 0, km = 0, l = 0;
  for (const s of instSamples) if (s.t > from) { ms += s.dt; km += s.km; l += s.l; }
  return { ms, km, l };
}
const instKmL = (s) => s.l > 0 ? Math.min(s.km / s.l, INST_MAX_KML) : INST_MAX_KML;
const instLH = (s) => s.l / (s.ms / 3600000);

function updateInstantEco(d, obdOn, mapKpa, now) {
  const fe = d.fuel_economy || 0;
  const dt = instLastAt ? now - instLastAt : 0;
  instLastAt = now;
  if (!obdOn || dt > INST_GAP_MS) instSamples = [];
  if (obdOn && dt > 0) {
    const h = dt / 3600000;
    instSamples.push({ t: now, dt, km: (d.speed_kmh || 0) * h, l: (d.fuel_rate_lh || 0) * h });
  }
  while (instSamples.length && instSamples[0].t <= now - INST_WINDOW_MS) instSamples.shift();

  const all = instSum(now - INST_WINDOW_MS);
  const arc = instSum(now - INST_ARC_WINDOW_MS);
  const arcOk = arc.ms >= INST_ARC_MIN_MS;

  // lit は点灯数。null なら全部消す、undefined ならそのまま置いておく
  let mode, text = '--', col, lit;
  if (!obdOn) {
    mode = 'off';
    col = '#333';
    lit = null;
  } else if (all.ms < INST_MIN_MS) {
    // 始動直後などで合計がまだたまっていない
    mode = 'none';
    col = rampColor(vacHueOf(mapKpa));
  } else if (fe === 0) {
    // 停車・低速。少ないほど青、多いほど赤 (km/L と同じく「青が良い」)
    mode = 'L/h';
    text = instLH(all).toFixed(2);
    const lh = instLH(arcOk ? arc : all);
    const frac = Math.min(lh / INST_ARC_MAX_LH, 1);
    col = instCol(frac);
    // 数字が 0.00 になる量なら、99.99 のときと同じく 1 個も点けない
    if (arcOk) lit = lh < 0.005 ? 0 : Math.max(1, Math.round(frac * INST_SEGS));
  } else {
    mode = 'km/L';
    text = instKmL(all).toFixed(2);
    const kml = instKmL(arcOk ? arc : all);
    const frac = 1 - Math.min(kml / INST_ARC_MAX_KML, 1);
    col = instCol(frac);
    // 99.99 (燃料カット中) は燃料を使っていないので 1 個も点けない (2026-12-25)
    if (arcOk) lit = kml >= INST_MAX_KML ? 0 : Math.max(1, Math.round(frac * INST_SEGS));
  }
  instValEl.setAttribute('fill', col);
  if (lit === null) {
    instLitTgt = instLitCur = 0;
    instArcEl.setAttribute('d', '');
  } else if (lit !== undefined) {
    instLitTgt = lit;
    instLitCol = col;
    if (!instArcRaf) instArcRaf = requestAnimationFrame(stepInstArc);
  }
  // 出し方が変わったとき (止まった、走り出した) は 0.6 秒を待たずに書き換える
  if (mode !== instMode || now - instTextAt >= INST_TEXT_MS) {
    instValEl.textContent = text;
    instUnitEl.textContent = mode === 'L/h' ? 'L/h' : 'km/L';
    instMode = mode;
    instTextAt = now;
  }
  return { mode, all };   // ECO 行の色に使う
}

// ECO 行の色は、瞬間燃費 (上と同じ 0.6 秒の合計) を平均燃費と比べて決める (2026-12-12)。
// 数字は平均燃費のままで、色は「いまの走りが平均を上げているか下げているか」を表す。
// 踏めば次の 0.6 秒で色が変わる (ユーザーと決めた。直近 500m の窓と比べて選んだ)。
//   平均と同じ = 黄緑 (105)、半分以下 = 赤 (0)、2 倍以上 = 青 (210)。間は比の対数で
//   なめらかに。赤〜青の並びは瞬間燃費と同じで、燃料カット中 (99.99) は青に張り付く。
//   12/25 に 7 色を等間隔に並べ直したのに合わせて、真ん中の色が平均になるようにした
//   (12/24 は平均 90・2 倍 = 水色 180・2.5 倍以上 = 青 210)
// 停車・低速 (瞬間燃費が L/h のとき) と、合計がまだたまっていないときは黄 (70) で止める。
// 止まっている間は計算上いつも「一番悪い」(距離 0) だが、平均の下がり方は加速中よりずっと
// ゆるい。黄は比で言えば 0.79 倍 (少し悪い) にあたる。6/9 の試作でも停車は黄だった。
// 2026-08-28〜10-18 の走行ログ 207 回 (約 118 時間) で数えると、比を 0.7/0.9/1.1/1.3 倍で
// 5 段に分けたときの色の段は走行中 1 分に 17 回変わる (直近 500m なら 4.2 回、1km なら 2.4 回)。
// 走行中の比の中央は 1.17 倍 (平均には停車中の燃料も入っているので、走っていれば上に出やすい)。
const ECO_HUE_SAME = INST_HUE_TOP / 2;   // 黄緑
const ECO_HUE_STOP = INST_HUE_TOP / 3;   // 黄
function ecoHueOf(inst, avg) {
  if (inst.mode !== 'km/L') return ECO_HUE_STOP;
  const r = instKmL(inst.all) / avg;
  return Math.max(0, Math.min(INST_HUE_TOP, ECO_HUE_SAME * (1 + Math.log2(r))));
}

// --- アイコン生成 ---
function createIconPath(svg, x, y, pathD, size) {
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  g.setAttribute('class', 'acc-dim');
  g.setAttribute('transform', `translate(${x - size/2}, ${y - size/2}) scale(${size/24})`);
  // bloom outline (下敷き、fill色を stroke として太く縁取り)
  const bloom = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  bloom.setAttribute('d', pathD);
  bloom.setAttribute('fill', 'none');
  bloom.setAttribute('stroke', '#444');
  bloom.setAttribute('stroke-width', '3');
  bloom.setAttribute('stroke-linejoin', 'round');
  bloom.setAttribute('opacity', '0.45');
  g.appendChild(bloom);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', pathD);
  p.setAttribute('fill', '#444');
  g.appendChild(p);
  svg.appendChild(g);
  // fill 変更 → bloom stroke 同期
  const origSet = p.setAttribute.bind(p);
  p.setAttribute = (k, v) => {
    origSet(k, v);
    if (k === 'fill') bloom.setAttribute('stroke', v);
  };
  return p;
}

// 葉は線画なので、グローも線ごとに太い下敷きを敷く。他のアイコン (塗りつぶし) は
// 画面上で外側に 2.5px・濃さ 0.45 のグローが出るので、それに合わせる。2026-12-25 までは
// 輪郭だけに 1.5px・0.4 で、柄には無く、葉だけ光っていないように見えていた。
// 葉脈には敷かない。点線なので、敷くと葉の中が縞模様になる。
function createLeafIcon(svg, x, y, size) {
  const LINE = 1.5;
  const scale = size / 20;
  const g = svgEl(svg, 'g', { class: 'acc-dim', transform: `translate(${x}, ${y}) rotate(60) scale(${scale})` });
  // 重なった所だけ濃くならないよう、濃さは下敷き全体にまとめて掛ける
  const glow = svgEl(g, 'g', { opacity: 0.45 });
  const line = (tag, attrs, hasGlow = true) => {
    const base = { fill: 'none', stroke: '#444', 'stroke-linejoin': 'round', ...attrs };
    const el = svgEl(g, tag, { ...base, 'stroke-width': LINE });
    if (!hasGlow) return el;
    const bloom = svgEl(glow, tag, { ...base, 'stroke-width': LINE + 2 * 2.5 / scale });
    const origSet = el.setAttribute.bind(el);
    el.setAttribute = (k, v) => {
      origSet(k, v);
      if (k === 'stroke') bloom.setAttribute(k, v);
    };
    return el;
  };
  return {
    outline: line('path', { d: ICON_LEAF }),
    vein: line('line', { x1: 0, y1: -8, x2: 0, y2: 10, 'stroke-dasharray': '3 2' }, false),
    stem: line('line', { x1: 0, y1: 13, x2: 0, y2: 18 }),
  };
}


// createIndicators: 右パネル構築
export function createIndicators(panelEl) {
  const svg = document.getElementById('rg');

  // === バキューム計 (-1.0 〜 0 bar) ===

  // バキューム計中心グラデーション
  let vDefs = svg.querySelector('defs');
  if (!vDefs) { vDefs = document.createElementNS('http://www.w3.org/2000/svg', 'defs'); svg.insertBefore(vDefs, svg.firstChild); }
  const vrg = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient');
  vrg.setAttribute('id', 'vacGlow');
  vrg.setAttribute('cx', MAP_CX); vrg.setAttribute('cy', MAP_CY); vrg.setAttribute('r', MAP_R);
  vrg.setAttribute('gradientUnits', 'userSpaceOnUse');
  [['0%', '#58587a'], ['50%', '#181824'], ['100%', '#000000']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    vrg.appendChild(s);
  });
  vDefs.appendChild(vrg);
  // メタリックベゼル用 linearGradient (速度計と同じ)
  const vBezel = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
  vBezel.setAttribute('id', 'vacBezelOuter');
  vBezel.setAttribute('x1', '0%'); vBezel.setAttribute('y1', '0%');
  vBezel.setAttribute('x2', '0%'); vBezel.setAttribute('y2', '100%');
  [['0%', '#3a3d44'], ['50%', '#5a5f68'], ['100%', '#4a4d54']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    vBezel.appendChild(s);
  });
  vDefs.appendChild(vBezel);
  const vBezelInner = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient');
  vBezelInner.setAttribute('id', 'vacBezelInner');
  vBezelInner.setAttribute('x1', '0%'); vBezelInner.setAttribute('y1', '0%');
  vBezelInner.setAttribute('x2', '0%'); vBezelInner.setAttribute('y2', '100%');
  [['0%', '#0a0a0e'], ['50%', '#1c1e24'], ['100%', '#04040a']].forEach(([o, c]) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'stop');
    s.setAttribute('offset', o); s.setAttribute('stop-color', c);
    vBezelInner.appendChild(s);
  });
  vDefs.appendChild(vBezelInner);

  const vBg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  vBg.setAttribute('cx', MAP_CX); vBg.setAttribute('cy', MAP_CY); vBg.setAttribute('r', MAP_R);
  vBg.setAttribute('fill', 'url(#vacGlow)');
  svg.insertBefore(vBg, vDefs.nextSibling);

  // (ベゼル一時無効化)

  // 外側のトラック (瞬間燃費)
  createGradientTrack(svg, MAP_CX, MAP_CY, MAP_R, ARC_W, MG_ARC_START, MG_ARC_END, '#040408', '#34344a', '#040408');
  // 内側のトラック (バキューム)
  createGradientTrack(svg, MAP_CX, MAP_CY, VAC_INNER_R, 10, MG_ARC_START, MG_ARC_END, '#020204', '#333345', '#020204');

  // 目盛りの線も数字も置かない (2026-10-08)。値は数字で読め、外側の瞬間燃費の
  // 消えている区切りが目盛りの代わりになる (区切り 6 個 = 0.2 bar)。
  // 目盛りの数字は 2026-10-04 に消した。

  // 瞬間燃費の区切り (外側)。消えている区切りを暗く並べ、点灯している分を上に重ねる
  const segDash = `${INST_SEG_DASH} ${INST_SEG_GAP}`;
  svgEl(svg, 'path', { d: instSegPath(INST_SEGS), fill: 'none', stroke: 'rgba(255,255,255,0.10)', 'stroke-width': 8, 'stroke-linecap': 'butt', 'stroke-dasharray': segDash });
  instArcEl = createBloom(svg, 'path', { d: '', fill: 'none', stroke: '#555', 'stroke-width': 8, 'stroke-linecap': 'butt', 'stroke-dasharray': segDash }, 7, 0.30);
  // バキュームのアーク (内側)
  mapArcEl = createBloom(svg, 'path', { d: '', fill: 'none', stroke: '#555', 'stroke-width': 6, 'stroke-linecap': 'round' }, 10, 0.35);

  // Needle
  // 先端は内側のリング (半径 104〜114) の手前で止め、バキュームのアークの先と少し
  // 離す。以前は MAP_R - 18 (= 107) で、先端がアークの上に乗ってくっついて見えた (2026-10-08)
  const [mnx0, mny0] = polar(MAP_CX, MAP_CY, MAP_R - 30, MG_ARC_START);
  const [mtx0, mty0] = polar(MAP_CX, MAP_CY, -10, MG_ARC_START);
  mapNeedleEl = createBloom(svg, 'line', { x1: mtx0, y1: mty0, x2: mnx0, y2: mny0, stroke: '#78909c', 'stroke-width': 4.5, 'stroke-linecap': 'round', 'transform-origin': `${MAP_CX}px ${MAP_CY}px` }, 8, 0.3);
  // Center dot
  svgEl(svg, 'circle', { cx: MAP_CX, cy: MAP_CY, r: 5, fill: '#1a1a22', stroke: '#444', 'stroke-width': 2 });

  // 瞬間燃費 — 針の上に重ねる (後に描いた方が前に出る)。速度計の回転数の数字と同じく、
  // 針が通っても数字が隠れない。下半分の「-0.47 / Bar」と同じく、数字の下に単位を
  // 置いて中央にそろえる。数字は 36 (38 まで入るが、見比べて一段控えめにした)。
  // いちばん広い「99.99」でも、上の角 (中心から 104.7) が内側のバキュームのアークの
  // にじみ (中心から 101 より外) に掛からない (2026-10-08 に実測)。
  // 単位は針の付け根 (y 150〜) の手前で止まる (2026-10-04 に実測)
  instValEl = svgEl(svg, 'text', { x: MAP_CX, y: MAP_CY - 47, class: 'g-num', fill: '#333', 'font-size': 36, 'text-anchor': 'middle' });
  instValEl.textContent = '--';
  bloomText(instValEl, 2.5, 0.45);
  // 単位は他の単位と同じ g-unit・白。大きさだけ 20 に落とす。数字が 26 と小さく、
  // 24 だと単位が数字とほぼ同じ大きさに見えたため (Bar は数字 48 に対して 24)
  instUnitEl = svgEl(svg, 'text', { x: MAP_CX, y: MAP_CY - 17, class: 'g-unit', fill: '#fff', 'font-size': 20, 'text-anchor': 'middle' });
  instUnitEl.textContent = 'km/L';

  // Value（ドロップシャドウ付き）
  mapValEl = svgEl(svg, 'text', { x: MAP_CX, y: MAP_CY + MAP_R * 0.38, class: 'g-num', fill: '#333', 'font-size': 48, 'text-anchor': 'middle' });
  addOffsetShadow(mapValEl);
  mapValEl.textContent = '--';
  // Unit — 数字との間を瞬間燃費 (数字と単位の間 約 16) とつり合わせる。
  // +44 では約 27 空いて、単位だけ離れて見えた (2026-10-02)
  mapUnitEl = svgEl(svg, 'text', { x: MAP_CX, y: MAP_CY + MAP_R * 0.38 + 36, class: 'g-unit', fill: '#fff', 'font-size': 24, 'text-anchor': 'middle' });
  mapUnitEl.textContent = 'Bar';

  // === 3行インジケーター ===
  // ガラスパネル（各行に角丸背景 + 色付きボーダー）
  function addIndPanel(y) {
    createBloom(svg, 'rect', { class: 'acc-dim', x: -12, y: y - 30, width: 270, height: 44, rx: 6, fill: 'rgba(255,255,255,0.13)', stroke: 'rgba(255,255,255,0.22)', 'stroke-width': 1.5 }, 6, 0.25);
  }

  // Row 0: ECO (葉アイコン、数字も色も平均燃費)
  const ecoY = IND_Y_START;
  addIndPanel(ecoY);
  const leafIcons = createLeafIcon(svg, IND_X_ICON + 16, ecoY - 12, 30);
  ecoIconEls = leafIcons;
  ecoValEl = svgEl(svg, 'text', { x: IND_X_VAL, y: ecoY + 6, class: 'g-num', fill: '#333', 'font-size': 40, 'text-anchor': 'middle' });
  ecoValEl.textContent = '--';
  svgEl(svg, 'text', { x: IND_X_UNIT, y: ecoY + 4, class: 'g-unit', fill: '#fff', 'font-size': 24, 'text-anchor': 'end' }).textContent = 'km/L';

  // Row 1: RNG (給油までの推定残距離、km)
  const rngY = IND_Y_START + IND_SPACING;
  addIndPanel(rngY);
  rngIconEl = createIconPath(svg, IND_X_ICON + 10, rngY - 8, ICON_FUELPUMP, 40);
  rngIconEl.setAttribute('fill', '#fff');
  rngValEl = svgEl(svg, 'text', { x: IND_X_VAL, y: rngY + 6, class: 'g-num', fill: '#fff', 'font-size': 40, 'text-anchor': 'middle' });
  rngValEl.textContent = '--';
  svgEl(svg, 'text', { x: IND_X_UNIT, y: rngY + 4, class: 'g-unit', fill: '#fff', 'font-size': 24, 'text-anchor': 'end' }).textContent = 'km';

  // Row 2: TRIP (今走った距離)
  const tripY = IND_Y_START + IND_SPACING * 2;
  addIndPanel(tripY);
  tripIconEl = createIconPath(svg, IND_X_ICON + 10, tripY - 8, ICON_ROAD, 40);
  tripValEl = svgEl(svg, 'text', { x: IND_X_VAL, y: tripY + 6, class: 'g-num', fill: '#333', 'font-size': 40, 'text-anchor': 'middle' });
  tripValEl.textContent = '0';
  svgEl(svg, 'text', { x: IND_X_UNIT, y: tripY + 4, class: 'g-unit', fill: '#fff', 'font-size': 24, 'text-anchor': 'end' }).textContent = 'km';

  // Row 3: OIL (オイル交換までの残距離)
  //
  // 一度 ATF 油温に入れ替えたが、オイル交換距離に戻した。全走行ログ
  // 622,534 サンプルを集計すると ATF は 97.4% の時間が 90℃以下で、
  // 危険域に入るのは新東名のような長い登り勾配に限られる。走行中に
  // 常時見る枠としては動きが乏しい。整備の残距離は毎日行動に繋がる
  // （あと何kmで交換するか）ため、こちらを常設に戻した。
  // ATF 油温は API とログには残っており、2画面目 (#178) で扱う。
  const oilY = IND_Y_START + IND_SPACING * 3;
  addIndPanel(oilY);
  oilIconEl = createIconPath(svg, IND_X_ICON + 10, oilY - 8, ICON_OIL, 40);
  oilValEl = svgEl(svg, 'text', { x: IND_X_VAL, y: oilY + 6, class: 'g-num', fill: '#333', 'font-size': 40, 'text-anchor': 'middle' });
  oilValEl.textContent = '--';
  oilLabelEl = svgEl(svg, 'text', { x: IND_X_UNIT, y: oilY + 4, class: 'g-unit', fill: '#fff', 'font-size': 24, 'text-anchor': 'end' });
  oilLabelEl.textContent = 'km';

  netIconEl = createNetIcon(svg);

  return {};
}

// --- Wi-Fi アイコン (画面の右上の角) ---
//
// ネットに出られるかを出す (2027-01-01)。値は API の net_state。
//   on   点灯 (緑)。更新の確認も記録の送信もできる
//   off  消灯 (暗い灰色)。出られない (ルーターが寝ている、まだつながっていない、など)
// 2026-12-30、ルーターが寝ていて更新が届かず、記録も取り出せないことが 3 回あった。
// 画面からは分からなかったので、ここに出す。
// 最初は「探している間は点滅」もあったが、翌日に外した (Pi はつながるまでずっと
// 探し続けるので、点滅を途中でやめても意味が変わらず、区別にならなかった)。
//
// 車の状態ではないので、OBD 未接続 (ACC) のあいだも消さない。起動アニメの間だけ隠す。
// 大きさは、速度の下の温度のアイコンと同じ高さ (絵の中身で 21.5)。置き場所は
// バキューム計の円の外側で、絵の右端と上端を画面の端から NET_MARGIN 空ける。
// #rg の viewBox は x=-30〜240。
const NET_ON = '#69f0ae';
const NET_OFF = '#333';
const NET_BOX = [4.2, 21, 1.4, 22.6]; // 絵の中身が占める範囲 (上, 下, 左, 右)。24x24 の枠の中
const NET_SCALE = TEMP_DIGIT_H / (NET_BOX[1] - NET_BOX[0]);
const NET_MARGIN = 11; // 画面の右端・上端からの空き。角に寄りすぎて見えたので 6 から少し内へ (2027-01-02)
let netIconEl = null;
let netShown = null;

function createNetIcon(svg) {
  const g = svgEl(svg, 'g', {
    class: 'net-icon', stroke: NET_OFF, fill: NET_OFF,
    transform: `translate(${240 - NET_MARGIN - NET_BOX[3] * NET_SCALE}, ${NET_MARGIN - NET_BOX[0] * NET_SCALE}) scale(${NET_SCALE})`,
  });
  // 下敷き (にじみ) と本体の 2 枚重ね。色は g の stroke / fill を受け継ぐ
  for (const [opacity, extra] of [[0.35, 2.2], [1, 0]]) {
    const layer = svgEl(g, 'g', { opacity });
    for (const d of ['M2.5 9.2a13.5 13.5 0 0 1 19 0', 'M5.8 12.7a8.8 8.8 0 0 1 12.4 0', 'M9.1 16.1a4.1 4.1 0 0 1 5.8 0']) {
      svgEl(layer, 'path', { d, fill: 'none', 'stroke-width': 2.1 + extra, 'stroke-linecap': 'round' });
    }
    svgEl(layer, 'circle', { cx: 12, cy: 19.4, r: 1.6 + extra / 3, stroke: 'none' });
  }
  return g;
}

function updateNetIcon(state) {
  if (!netIconEl || state === netShown) return;
  netShown = state;
  const color = state === 'on' ? NET_ON : NET_OFF;
  netIconEl.setAttribute('stroke', color);
  netIconEl.setAttribute('fill', color);
}

// MAP 直接アニメーション（起動アニメ用）
export function setMapDirect(pct, col) {
  if (!mapArcEl) return;
  const angle = MG_ARC_START + pct * MG_ARC_SWEEP;
  mapArcEl.setAttribute('d', pct > 0.001 ? arcPath(MAP_CX, MAP_CY, VAC_INNER_R, MG_ARC_START, angle) : '');
  mapNeedleEl.style.transition = 'none';
  rotateWithBloom(mapNeedleEl, `rotate(${angle - MG_ARC_START}deg)`);
  if (col) { mapArcEl.setAttribute('stroke', col); mapNeedleEl.setAttribute('stroke', col); }
}

export function restoreMapTransition() {
  if (mapNeedleEl) {
    mapNeedleEl.style.transition = 'transform 0.05s ease-out';  // 針は即応答
    if (mapNeedleEl._bloom) mapNeedleEl._bloom.style.transition = 'transform 0.8s cubic-bezier(0.18, 0.89, 0.32, 1.15)';
  }
}

// OIL lamp colors (2画面目へ移した際に再利用する)
const OIL_COLORS = { green: '#69f0ae', yellow: '#fdd835', orange: '#ff9800', red: '#f44336' };

// ATF 油温の色。キーは API の atf_level (空文字 = 正常)。
//
// 区分は「1段 = 油の寿命が半分」で刻んである (internal/can/obd.go を参照)。
// 実測 24.1時間での滞在割合は 緑59% / 黄緑21% / 黄14% / 橙5% / 赤0%。
// 高速に乗ると黄緑が主役になり、踏み続けると黄へ移る。
const ATF_COLORS = {
  '': '#69f0ae',        // 〜90℃    緑     普段。街乗りとアイドリングはほぼここ
  warm: '#c6ff00',      // 90-100   黄緑   高速に乗った。想定内
  caution: '#fdd835',   // 100-110  黄     踏んでいる。劣化が5倍で進む
  hot: '#ff9800',       // 110-120  橙     新東名で58分続いた領域
  danger: '#f44336',    // 120〜    赤     24時間の実測で未到達
};

// updateIndicators: APIデータで更新
export function updateIndicators(dom, d, conf) {
  // Wi-Fi アイコン。net_state を返さない古いバイナリなら wifi_connected で代える
  updateNetIcon(d.net_state || (d.wifi_connected ? 'on' : 'off'));

  // バキューム (kPa → bar)
  const mapKpa = d.intake_map || 0;
  // OBD 未接続時 (ACC OFF) は大気圧 = 101.3 kPa (= 0 bar) に針を強制
  if (d.obd_connected !== false) {
    mapTgt = (mapKpa - 101.3) / 100;
  } else {
    mapTgt = -1.0;
  }
  if (!mapRaf) mapRaf = requestAnimationFrame(lerpMap);

  // 瞬間燃費 (バキューム計の中)
  const inst = updateInstantEco(d, d.obd_connected !== false, mapKpa, performance.now());

  // ECO 平均燃費 (Row 0) — 数字は平均燃費、色は瞬間燃費を平均と比べて決める (ecoHueOf)。
  // 2026-10-02〜12-11 は色も平均燃費の値 (0 km/L 赤 → eco_gradient_max_kmpl 以上で緑) で、
  // ふだんのタンク平均 (11.8〜13.9 km/L) ではずっと緑のまま動かなかった
  const avgEco = Math.min(d.avg_fuel_economy || 0, 99.99);
  const hasAvg = avgEco > 0.1;
  ecoValEl.textContent = hasAvg ? avgEco.toFixed(2) : '--';
  const ecoCol = hasAvg ? rampColor(ecoHueOf(inst, avgEco)) : '#fff';
  ecoValEl.setAttribute('fill', ecoCol);
  ecoIconEls.outline.setAttribute('stroke', ecoCol);
  ecoIconEls.vein.setAttribute('stroke', ecoCol);
  ecoIconEls.stem.setAttribute('stroke', ecoCol);


  // RNG (給油までの推定残距離) — 色は残量警告 (ZJ-VE 46L タンク基準)
  const rngKm = d.range_to_empty_km || 0;
  if (rngKm > 0) {
    rngValEl.textContent = rngKm.toFixed(1);
    // 残り 150/100/50km で黄・橙・赤。2026-11-18 から、空に近いところは推定残量から
    // 差し引いて出す (推定 10L 未満で差し引き始め、7L 以下で 3L。fuel.go の
    // rangeReserveL)。警告灯 (推定 7.6〜8.4L) は燃費 11.5〜15.5km/L で RNG 60〜105km、
    // おおむね橙で点く。TRIP の色 (300/400/500) とは燃費によって前後する (下の TRIP を参照)
    const rngCol = rngKm >= 150 ? '#69f0ae' : rngKm >= 100 ? '#fdd835' : rngKm >= 50 ? '#ff9800' : '#f44336';
    rngValEl.setAttribute('fill', rngCol);
    rngIconEl.setAttribute('fill', rngCol);
  } else {
    rngValEl.textContent = '--';
    rngValEl.setAttribute('fill', '#fff');
    rngIconEl.setAttribute('fill', '#fff');
  }

  // TRIP — 色は給油の目安。300km で黄、400km で橙、500km で赤。
  //
  // 距離で決めた色は、どこに置いてもどれかの燃費で外れる。RNG + TRIP ≒ 満タンで
  // 走れる距離 (約 42L × そのタンクの燃費) なので、RNG とそろうのは特定の燃費だけ。
  // そこで段ごとに意味を持たせた (警告灯は推定残り 7.6〜8.4L で点く、2 回分):
  //   黄 300km — 燃費の悪いタンクでも、警告灯まで 75km 以上ある
  //   橙 400km — 燃費の悪いタンクでは警告灯が点いた後 (11/4 は 11.78km/L・375.5km で点灯)
  //   赤 500km — 燃費の良いタンク (10/14 は 13.9km/L・504.8km) でも警告灯が点く頃
  // 燃費の悪いタンクでは橙のあたりで RNG が先に進み、赤は計算上空になった後。
  // 色が食い違ったら RNG が正しい。
  //
  // 〜2026-10-18 は 350/400/450 (13.9km/L のタンクで早すぎた)。〜2026-11-04 は
  // 400/450/500 (11.85km/L のタンクで、黄になる前に警告灯が点く見込みになった)。
  // /api/config の trip_warn_km / trip_danger_km はここでは使っていない
  const tripKm = d.trip_km || 0;
  tripValEl.textContent = tripKm >= 0.1 ? tripKm.toFixed(1) : '0';
  const tripCol = tripKm < 300 ? '#69f0ae' : tripKm < 400 ? '#fdd835' : tripKm < 500 ? '#ff9800' : '#f44336';
  tripValEl.setAttribute('fill', tripCol);
  tripIconEl.setAttribute('fill', tripCol);
  setFilter(tripIconEl.parentNode, 'url(#glow-mid)');

  // OIL (オイル交換までの残距離)
  //
  // 色はアプリ側の判定 (oil_alert) に従う。閾値を UI 側で持たないのは、
  // 判定を1か所にまとめて食い違いを防ぐため。
  const oilCurrent = d.oil_current_km;
  const oilCol = OIL_COLORS[d.oil_alert || 'green'] || OIL_COLORS.green;
  if (oilCurrent != null) {
    oilValEl.textContent = Math.round(oilCurrent).toLocaleString();
  } else {
    oilValEl.textContent = '--';
  }
  oilValEl.setAttribute('fill', oilCol);
  oilIconEl.setAttribute('fill', oilCol);
  setFilter(oilIconEl.parentNode, 'url(#glow-mid)');
}
