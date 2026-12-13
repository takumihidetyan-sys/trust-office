/* みんなのオフィス 3D表示：7人をボクセル（立方体の積み木）で作る（2026-12-13 の3D試作から移した）
   - 座標は積み木1個 = 1。x は右、y は上、z は手前（正面）
   - 部品（胴体・頭・腕・足・しっぽ）ごとに作り、回転の中心（肩・腰・首）を決めておく
   - 色は本体のドット絵から拾った */
import * as THREE from 'three';

export const S = 0.04; // 積み木1個の大きさ（部屋の単位）

export class Vox {
  constructor() { this.m = new Map(); }
  k(x, y, z) { return x + ',' + y + ',' + z; }
  set(x, y, z, c) { this.m.set(this.k(x, y, z), c); }
  del(x, y, z) { this.m.delete(this.k(x, y, z)); }
  has(x, y, z) { return this.m.has(this.k(x, y, z)); }
  fill(x0, x1, y0, y1, z0, z1, c) { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) this.set(x, y, z, typeof c === 'function' ? c(x, y, z) : c); }
  // 角の丸い箱（p が大きいほど四角に近い）
  blob(x0, x1, y0, y1, z0, z1, c, p = 4) {
    const cx = (x0 + x1 + 1) / 2, cy = (y0 + y1 + 1) / 2, cz = (z0 + z1 + 1) / 2;
    const rx = (x1 - x0 + 1) / 2, ry = (y1 - y0 + 1) / 2, rz = (z1 - z0 + 1) / 2;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const v = Math.abs((x + 0.5 - cx) / rx) ** p + Math.abs((y + 0.5 - cy) / ry) ** p + Math.abs((z + 0.5 - cz) / rz) ** p;
      if (v <= 1.02) this.set(x, y, z, typeof c === 'function' ? c(x, y, z) : c);
    }
  }
  frontZ(x, y) { for (let z = 40; z >= -40; z--) if (this.has(x, y, z)) return z; return null; }
  // いちばん手前の積み木に色をぬる（顔・模様）
  paint(x, y, c) { const z = this.frontZ(x, y); if (z !== null) this.set(x, y, z, c); }
  paintAll(list, c) { list.forEach(([x, y]) => this.paint(x, y, c)); }
  // 顔の部分を1段くぼませて、肌の色にする（フードの中の顔）
  carve(inside, c, xs, ys) {
    for (let x = xs[0]; x <= xs[1]; x++) for (let y = ys[0]; y <= ys[1]; y++) {
      if (!inside(x, y)) continue;
      const z = this.frontZ(x, y); if (z === null) continue;
      this.del(x, y, z); this.set(x, y, z - 1, c);
    }
  }
  each(fn) { this.m.forEach((c, key) => { const [x, y, z] = key.split(',').map(Number); fn(x, y, z, c); }); }
  recolor(fn) { this.each((x, y, z, c) => { const n = fn(x, y, z, c); if (n && n !== c) this.set(x, y, z, n); }); }
}

const FACES = [
  { d: [-1, 0, 0], c: [[0, 1, 0], [0, 0, 0], [0, 1, 1], [0, 0, 1]] },
  { d: [1, 0, 0], c: [[1, 1, 1], [1, 0, 1], [1, 1, 0], [1, 0, 0]] },
  { d: [0, -1, 0], c: [[1, 0, 1], [0, 0, 1], [1, 0, 0], [0, 0, 0]] },
  { d: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [0, 1, 0], [1, 1, 0]] },
  { d: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [1, 1, 0], [0, 1, 0]] },
  { d: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]] },
];
const voxMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });

// 見えている面だけを1つの形にまとめる。pivot（回転の中心）を原点にする
export function voxMesh(v, pivot) {
  const pos = [], nor = [], col = [];
  const c = new THREE.Color();
  v.each((x, y, z, hex) => {
    c.set(hex);
    const j = 1 + (((x * 7 + y * 13 + z * 5) % 5 + 5) % 5 - 2) * 0.012; // ほんの少し色をゆらして積み木らしく
    FACES.forEach(f => {
      if (v.has(x + f.d[0], y + f.d[1], z + f.d[2])) return;
      const q = f.c.map(p => [(x + p[0] - pivot[0]) * S, (y + p[1] - pivot[1]) * S, (z + p[2] - pivot[2]) * S]);
      [0, 1, 2, 2, 1, 3].forEach(i => { pos.push(...q[i]); nor.push(...f.d); col.push(c.r * j, c.g * j, c.b * j); });
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, voxMat); m.castShadow = true; m.receiveShadow = true;
  const grp = new THREE.Group(); grp.position.set(pivot[0] * S, pivot[1] * S, pivot[2] * S); grp.add(m);
  return grp;
}

/* ---------- 共通の部品 ---------- */
const EYE = '#2a1d16', CHEEK = '#f6a9b8';
// 左右の足。腰（上の端）を回転の中心にする
function legs(xL, xR, w, top, z0, z1, color, shoe, shoeH = 2, shoeFront = 0) {
  const one = x0 => {
    const v = new Vox();
    if (top >= shoeH) v.fill(x0, x0 + w - 1, shoeH, top, z0, z1, color);
    v.fill(x0, x0 + w - 1, 0, shoeH - 1, z0, z1 + shoeFront, shoe);
    return [v, [x0 + w / 2, top + 1, (z0 + z1 + 1) / 2]];
  };
  return [one(xL), one(xR)];
}
// 左右対称の点の組を作る（正面から見て左の x を渡すと、右も足す）
const pair = list => list.flatMap(([x, y]) => [[x, y], [-1 - x, y]]);

/* ---------- ラスカるる ---------- */
function rascalulu() {
  const O = '#fb8d2e', W = '#fdfdf6', C = '#ffe7c6', B = '#7a4a2a', BD = '#3d2618', T = '#eba3a8', TD = '#c9798a';
  const [legL, legR] = legs(-5, 1, 4, 3, -2, 1, O, B, 1);
  const body = new Vox();
  for (let x = -6; x <= 5; x++) for (let y = 4; y <= 12; y++) for (let z = -4; z <= 3; z++) {
    const ex = x === -6 || x === 5, ez = z === -4 || z === 3;
    if ((ex && ez) || (ex && ez && y === 12)) continue;
    body.set(x, y, z, O);
  }
  for (let x = -4; x <= 3; x++) for (let y = 5; y <= 11; y++) if (!((x === -4 || x === 3) && (y === 5 || y === 11))) body.set(x, y, 3, W);
  body.fill(-1, 0, 11, 11, 4, 4, TD); body.fill(-1, 0, 8, 10, 4, 4, T); body.fill(-1, 0, 7, 7, 4, 4, TD);
  const arm = x0 => { const v = new Vox(); v.fill(x0, x0 + 2, 7, 11, -2, 1, O); v.fill(x0, x0 + 2, 5, 6, -2, 1, B); return v; };
  const head = new Vox();
  head.blob(-8, 7, 13, 27, -7, 6, O, 4);
  head.carve((x, y) => ((x + 0.5) / 6.1) ** 2 + ((y + 0.5 - 19.2) / 5.3) ** 2 <= 1, C, [-7, 6], [13, 26]);
  head.paintAll([[-3, 19], [-3, 20], [2, 19], [2, 20], [-1, 17], [0, 17]], BD);
  head.paintAll(pair([[-5, 17], [-4, 17]]), CHEEK);
  head.paintAll(pair([[-7, 15], [-7, 16], [-8, 16], [-7, 20], [-8, 20], [-8, 21]]), B);
  for (const sign of [-1, 1]) {
    const X = x => (sign < 0 ? x : -1 - x);
    for (let y = 26; y <= 33; y++) {
      const w = 34 - y;
      for (let i = 0; i < w; i++) for (let z = -3; z <= 1; z++) head.set(X(-8 + i), y, z, O);
      if (y >= 28 && y <= 31) for (let i = 1; i < w - 2; i++) head.set(X(-8 + i), y, 2, B);
    }
  }
  const tail = new Vox();
  for (let i = 0; i <= 28; i++) {
    const t = i / 28;
    const px = 3 + t * 8, py = 4 + Math.sin(t * Math.PI * 0.9) * 6 + t * 3, pz = -5 - t * 3.5;
    const r = 2.9 - Math.abs(t - 0.55) * 1.4;
    const band = Math.floor(t * 7) % 2 ? B : O;
    for (let x = Math.floor(px - r); x <= px + r; x++) for (let y = Math.floor(py - r); y <= py + r; y++) for (let z = Math.floor(pz - r); z <= pz + r; z++)
      if ((x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2 + (z + 0.5 - pz) ** 2 <= r * r) tail.set(x, y, z, band);
  }
  return {
    parts: { body: [body, [0, 0, 0]], head: [head, [0, 13, 0]], armL: [arm(-9), [-7, 11.5, 0]], armR: [arm(6), [7, 11.5, 0]], legL, legR, tail: [tail, [3, 5, -4]] },
    top: 33, wave: 'arm', line: 'おはよう！',
  };
}

/* ---------- ミニたく：黒髪・黒ぶちメガネ・青いシャツ ---------- */
function minitaku() {
  const SK = '#f6d6bd', HAIR = '#2b2b30', SH = '#1f4d78', SH2 = '#3b78b0', P = '#1d2f4a', SHOE = '#1b1b1f', GL = '#16161a', LENS = '#dfe7ee';
  const [legL, legR] = legs(-4, 1, 3, 9, -2, 1, P, SHOE, 2, 1);
  const shirt = (x, y, z) => ((x * 3 + y * 5 + z * 7) % 6 === 0 ? SH2 : SH); // 柄
  const body = new Vox();
  body.blob(-5, 4, 10, 19, -3, 2, shirt, 6);
  body.paintAll([[-1, 19], [0, 19], [-1, 18], [0, 18]], SK); // 襟元
  body.paintAll([[-2, 19], [1, 19]], '#e9eef4');             // 襟
  const arm = x0 => { const v = new Vox(); v.fill(x0, x0 + 2, 15, 18, -2, 1, shirt); v.fill(x0, x0 + 2, 10, 14, -1, 1, SK); return v; };
  const head = new Vox();
  head.blob(-6, 5, 20, 31, -5, 5, SK, 3.5);
  head.recolor((x, y, z) => (y >= 28 || (z <= -2 && y >= 22) || ((x <= -6 || x >= 5) && y >= 24) ? HAIR : null));
  head.paintAll([[-6, 27], [-5, 27], [-4, 27], [-3, 27], [4, 27]], HAIR); // 前髪
  // メガネ：上下の縁と左右の縁、まん中のブリッジ
  for (const [a, b] of [[-5, -2], [1, 4]]) {
    for (let x = a; x <= b; x++) { head.paint(x, 26, GL); head.paint(x, 23, GL); }
    for (const y of [24, 25]) { head.paint(a, y, GL); head.paint(b, y, GL); for (let x = a + 1; x < b; x++) head.paint(x, y, LENS); }
  }
  head.paintAll([[-1, 25], [0, 25]], GL);
  head.paintAll([[-3, 24], [-3, 25], [2, 24], [2, 25]], EYE);
  head.paintAll([[-1, 21], [0, 21]], '#c0705a');
  head.paintAll([[-6, 22], [5, 22]], CHEEK);
  return {
    parts: { body: [body, [0, 0, 0]], head: [head, [0, 20, 0]], armL: [arm(-8), [-6.5, 18.5, 0]], armR: [arm(5), [6.5, 18.5, 0]], legL, legR },
    top: 31, wave: 'arm', line: '投稿いくよ！',
  };
}

/* ---------- ちびしば：後ろ向きの黒いキャップ・白いトレーナー・腕組み ---------- */
function chibishiba() {
  const SK = '#f0cca8', HAIR = '#2a2a2e', CAP = '#222226', WH = '#f7f7f5', WH2 = '#e6e6e3', P = '#243048', SHOE = '#1b1b1f';
  const [legL, legR] = legs(-5, 1, 4, 7, -2, 1, P, SHOE, 2, 1);
  const body = new Vox();
  body.blob(-7, 6, 8, 18, -4, 3, WH, 5);
  body.fill(-6, 5, 8, 8, -3, 2, WH2);               // すそ
  body.fill(-9, -8, 11, 17, -2, 1, WH); body.fill(7, 8, 11, 17, -2, 1, WH); // 二の腕
  // 腕組み：前で重ねた2本の腕
  const LINE = '#c9c9c6';
  body.fill(-6, 6, 9, 9, 4, 5, LINE);                // 下の腕の影
  body.fill(-5, 5, 10, 11, 4, 5, WH2);               // 下の腕
  body.fill(-6, 4, 12, 12, 5, 6, LINE);              // 上の腕の影
  body.fill(-6, 4, 13, 14, 5, 6, WH);                // 上の腕（手前に重ねる）
  body.fill(5, 6, 13, 14, 5, 6, SK); body.fill(-7, -6, 10, 11, 4, 5, SK); // 手
  body.fill(-9, -7, 11, 14, 2, 4, WH); body.fill(7, 8, 9, 12, 2, 4, WH);  // ひじから前へ
  const head = new Vox();
  head.blob(-7, 6, 19, 31, -6, 5, SK, 3.5);
  head.recolor((x, y, z) => (y >= 28 ? CAP : (z <= -3 && y >= 21) || ((x <= -7 || x >= 6) && y >= 24) ? HAIR : null));
  head.fill(-4, 3, 28, 28, -10, -6, CAP);           // つば（後ろ向き）
  for (let x = -4; x <= 3; x++) head.paint(x, 28, '#4a4a52'); // キャップの留め具の帯（後ろ向きなので前に見える）
  head.paintAll([[-1, 28], [0, 28]], '#8a8a92');
  head.fill(-8, -8, 22, 24, -1, 0, SK); head.fill(7, 7, 22, 24, -1, 0, SK); // 耳
  head.paintAll(pair([[-5, 26], [-4, 26], [-3, 25]]), '#3a2a22'); // 眉（むっ）
  head.paintAll([[-4, 24], [3, 24], [-4, 23], [3, 23]], EYE);
  head.paintAll([[-1, 21], [0, 21], [-2, 20], [1, 20]], '#8a4a3a'); // への字口
  head.paintAll(pair([[-6, 22], [-5, 22]]), CHEEK);
  return {
    parts: { body: [body, [0, 0, 0]], head: [head, [0, 19, 0]], legL, legR },
    top: 31, wave: 'nod', line: 'おう、よろしく',
  };
}

/* ---------- Claude：角のあるオレンジの子、ノートパソコンを持つ ---------- */
function claude() {
  const O = '#f8862f', OD = '#d4692a', OL = '#fba35c', LAP = '#5d5f66', LAPL = '#8a8d96';
  const [legL, legR] = legs(-5, 2, 3, 2, -2, 1, O, OD, 1);
  const body = new Vox();
  body.blob(-8, 7, 3, 17, -5, 4, (x, y) => (y >= 16 && x < 0 ? OL : O), 3);
  for (const sign of [-1, 1]) {
    const X = x => (sign < 0 ? x : -1 - x);
    [[17, -6, -3], [18, -6, -4], [19, -7, -5], [20, -8, -6], [21, -8, -6], [22, -8, -6], [23, -7, -5], [24, -6, -5]]
      .forEach(([y, a, b]) => { for (let x = a; x <= b; x++) for (let z = -2; z <= 0; z++) body.set(X(x), y, z, y >= 23 ? OD : O); });
  }
  body.paintAll([[-4, 12], [-4, 13], [3, 12], [3, 13], [-1, 10], [0, 10], [-2, 11], [1, 11]], EYE);
  body.paintAll(pair([[-6, 10], [-5, 10]]), CHEEK);
  body.fill(-5, 4, 3, 9, 5, 5, LAP);                 // パソコンのふた
  for (const y of [5, 7]) for (let x = -3; x <= 2; x++) body.set(x, y, 6, LAPL);
  body.set(-1, 8, 6, '#c9ccd4'); body.set(0, 8, 6, '#c9ccd4');
  const arm = sign => {
    const v = new Vox(), X = x => (sign < 0 ? x : -1 - x);
    for (let x = -10; x <= -8; x++) for (let y = 6; y <= 9; y++) for (let z = -1; z <= 2; z++) v.set(X(x), y, z, O);
    for (let x = -8; x <= -7; x++) for (let y = 6; y <= 7; y++) for (let z = 3; z <= 5; z++) v.set(X(x), y, z, O);
    return v;
  };
  return {
    parts: { body: [body, [0, 0, 0]], armL: [arm(-1), [-8, 9, 0]], armR: [arm(1), [8, 9, 0]], legL, legR },
    top: 24, wave: 'arm', line: 'お仕事開始！',
  };
}

/* ---------- Obsidianくん：むらさきの結晶 ---------- */
function obsidian() {
  const L = '#b9a2ea', M = '#8462cc', D = '#4c329e', HL = '#e6dcf6';
  const body = new Vox();
  for (let y = 4; y <= 31; y++) {
    const w = y < 9 ? 2 + (y - 4) * 0.8 : y <= 23 ? 6 : 6 - (y - 23) * 0.75;
    for (let x = -7; x <= 6; x++) for (let z = -5; z <= 4; z++) {
      const xc = x + 0.5, zc = z + 0.5;
      if (Math.abs(zc) > w * 0.62 || Math.abs(xc) + Math.abs(zc) * 0.55 > w) continue;
      const col = y >= 25 && xc < 0 ? HL : xc < -w * 0.35 ? L : xc > w * 0.35 ? D : M;
      body.set(x, y, z, col);
    }
  }
  body.paintAll([[-3, 19], [-3, 20], [2, 19], [2, 20], [-1, 16], [0, 16], [-2, 17], [1, 17]], EYE);
  body.paintAll([[-4, 17], [3, 17]], CHEEK);
  const shard = (sign, col) => {
    const v = new Vox(), X = x => (sign < 0 ? x : -1 - x);
    [[9, -8, -8], [10, -9, -7], [11, -9, -7], [12, -9, -7], [13, -9, -7], [14, -9, -7], [15, -8, -8]]
      .forEach(([y, a, b]) => { for (let x = a; x <= b; x++) for (let z = -1; z <= 0; z++) v.set(X(x), y, z, col); });
    return v;
  };
  const leg = (x0, col) => { const v = new Vox(); v.fill(x0, x0 + 2, 1, 3, -1, 1, col); v.fill(x0 + 1, x0 + 1, 0, 0, -1, 1, col); return [v, [x0 + 1.5, 4, 0]]; };
  return {
    parts: { body: [body, [0, 0, 0]], armL: [shard(-1, L), [-7, 15, 0]], armR: [shard(1, D), [7, 15, 0]], legL: leg(-4, M), legR: leg(1, D) },
    top: 31, wave: 'arm', line: '記録しておくね',
  };
}

/* ---------- チャッピー：白いフードのローブ、黒い手帳を持つ ---------- */
function chappy() {
  const W = '#f7f7f5', WS = '#dedede', SK = '#fde4cc', G = '#9a9a9a', TAB = '#26262b', SHOE = '#1b1b1f';
  const [legL, legR] = legs(-5, 1, 4, 1, -2, 1, SHOE, SHOE, 2, 1);
  const body = new Vox();
  for (let y = 2; y <= 17; y++) {
    const hw = y < 5 ? 8 : 7;
    for (let x = -hw; x <= hw - 1; x++) for (let z = -4; z <= 3; z++) {
      if ((x === -hw || x === hw - 1) && (z === -4 || z === 3)) continue;
      body.set(x, y, z, y === 2 ? WS : W);
    }
  }
  for (let x = -4; x <= 3; x++) for (let y = 7; y <= 14; y++) { const d = Math.hypot(x + 0.5, y - 10.5); if (d >= 1.3 && d <= 2.8) body.paint(x, y, G); } // 胸のマーク
  const arm = (sign, tablet) => {
    const v = new Vox(), X = x => (sign < 0 ? x : -1 - x);
    for (let x = -10; x <= -8; x++) { for (let y = 9; y <= 16; y++) for (let z = -2; z <= 1; z++) v.set(X(x), y, z, W); for (let y = 7; y <= 8; y++) for (let z = -1; z <= 1; z++) v.set(X(x), y, z, SK); }
    if (tablet) for (let x = -10; x <= -8; x++) for (let y = 5; y <= 10; y++) v.set(X(x), y, 2, TAB);
    return v;
  };
  const head = new Vox();
  head.blob(-8, 7, 18, 32, -6, 5, W, 3);
  head.carve((x, y) => ((x + 0.5) / 5.6) ** 2 + ((y + 0.5 - 24) / 5) ** 2 <= 1, SK, [-7, 6], [18, 30]);
  head.paintAll([[-3, 24], [-3, 25], [2, 24], [2, 25]], EYE);
  head.paintAll([[-1, 22], [0, 22], [-2, 23], [1, 23]], '#5a3a2a');
  head.paintAll([[-5, 23], [4, 23]], CHEEK);
  return {
    parts: { body: [body, [0, 0, 0]], head: [head, [0, 18, 0]], armL: [arm(-1, false), [-8, 16, 0]], armR: [arm(1, true), [8, 16, 0]], legL, legR },
    top: 32, wave: 'arm', line: '相談のるよ',
  };
}

/* ---------- ジェミたん：青からピンクの星、虫眼鏡と資料を持つ ---------- */
function gemini() {
  const blue = new THREE.Color('#6a86f2'), purple = new THREE.Color('#8f7ae6'), pink = new THREE.Color('#e88cc4');
  const tmp = new THREE.Color();
  const grad = (x, y) => {
    const t = Math.min(1, Math.max(0, (x + 15) / 30 * 0.75 + (20 - y) / 30 * 0.35));
    if (t < 0.5) tmp.copy(blue).lerp(purple, t * 2); else tmp.copy(purple).lerp(pink, (t - 0.5) * 2);
    return '#' + tmp.getHexString();
  };
  const body = new Vox();
  const cy = 17, R = 14.5, r = 7.5, SEG = Math.PI * 2 / 5;
  for (let x = -15; x <= 14; x++) for (let y = 2; y <= 33; y++) {
    const xc = x + 0.5, yc = y + 0.5 - cy, d = Math.hypot(xc, yc);
    let th = Math.atan2(xc, yc); if (th < 0) th += Math.PI * 2;
    const f = Math.abs(((th % SEG) - SEG / 2) / (SEG / 2)); // 星の先で1、くぼみで0
    const rad = r + (R - r) * f ** 1.3;
    if (d > rad) continue;
    const zmax = d < r * 0.85 ? 3 : 2, zmin = d < r * 0.85 ? -4 : -3;
    for (let z = zmin; z <= zmax; z++) body.set(x, y, z, grad(x, y));
  }
  body.carve((x, y) => ((x + 0.5) / 6.5) ** 2 + ((y + 0.5 - 18) / 5) ** 2 <= 1, '#fbe4d8', [-7, 6], [12, 24]);
  body.paintAll([[-3, 18], [-3, 19], [2, 18], [2, 19], [-1, 15], [0, 15], [-2, 16], [1, 16]], EYE);
  body.paintAll([[-5, 16], [4, 16]], '#f6a9c0');
  // 触角と星
  for (const [x, col] of [[-6, '#4f7cf0'], [5, '#ef7fb0']]) {
    for (let y = 25; y <= 31; y++) body.set(x, y, 0, '#5b5b7a');
    [[0, 33], [0, 32], [0, 34], [-1, 33], [1, 33]].forEach(([dx, y]) => { body.set(x + dx, y, 0, col); body.set(x + dx, y, -1, col); });
  }
  const [legL, legR] = legs(-4, 1, 3, 9, -1, 1, '#7f6fd6', '#6253b8', 2, 1);
  const armL = new Vox(); // 虫眼鏡を持つ手
  armL.fill(-11, -9, 9, 12, -1, 1, '#7f8ce8'); armL.fill(-11, -9, 7, 8, -1, 1, '#fbe4d8');
  for (let x = -17; x <= -9; x++) for (let y = 11; y <= 19; y++) {
    const d = Math.hypot(x + 0.5 + 13, y + 0.5 - 15.5);
    if (d <= 2.6) armL.set(x, y, 2, '#bfe3f7'); else if (d <= 3.8) armL.set(x, y, 2, '#a0522d');
  }
  [[-11, 10], [-10, 9]].forEach(([x, y]) => armL.set(x, y, 2, '#8a4a2a'));
  const armR = new Vox(); // 資料を持つ手
  armR.fill(8, 10, 9, 12, -1, 1, '#d58ad0'); armR.fill(8, 10, 7, 8, -1, 1, '#fbe4d8');
  armR.fill(8, 12, 4, 10, 2, 2, '#f4f4f0');
  for (const y of [5, 7, 9]) for (let x = 9; x <= 11; x++) armR.set(x, y, 3, '#c8c8d8');
  return {
    parts: { body: [body, [0, 0, 0]], armL: [armL, [-9, 12, 0]], armR: [armR, [9, 12, 0]], legL, legR },
    top: 34, wave: 'arm', line: '調べてみる！',
  };
}

// 本体と同じ順番・名前・役割
export const CAST = [
  { id: 'rascalulu', name: 'ラスカるる', role: '朝刊・連絡', make: rascalulu },
  { id: 'minitaku', name: 'ミニたく', role: 'AI・DX推進', make: minitaku },
  { id: 'chibishiba', name: 'ちびしば', role: '代表', make: chibishiba },
  { id: 'claude', name: 'Claude', role: '開発', make: claude },
  { id: 'obsidian', name: 'Obsidianくん', role: '資料・保管', make: obsidian },
  { id: 'chappy', name: 'チャッピー', role: '相談役', make: chappy },
  { id: 'gemini', name: 'ジェミたん', role: '調査役', make: gemini },
];

// 部品を組み立てる。足は root に、ほかは弾む bodyG に付ける
export function build(info) {
  const def = info.make();
  const root = new THREE.Group(), bodyG = new THREE.Group(); root.add(bodyG);
  const out = { root, bodyG, def, info };
  for (const [name, [v, pivot]] of Object.entries(def.parts)) {
    const g = voxMesh(v, pivot); out[name] = g;
    (name.startsWith('leg') ? root : bodyG).add(g);
  }
  return out;
}
