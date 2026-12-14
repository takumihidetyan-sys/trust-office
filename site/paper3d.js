/* 朝刊が開く 3D（2026-12-15 たくみ「新聞の挙動がおかしい。3Dで作り込みして」）
   - 本物の紙を three.js で組む。表の絵は、いま開こうとしている朝刊の紙面（ダイアログの中身）を、その場で描き写したもの
   - 紙は上半分と下半分の2枚。下半分は折り目（真ん中の線）を軸に回る。たたんだときは下半分が後ろに折り返してある
   - 開く：二つ折りの紙が朝刊の帯から飛んできて、画面の中ほどで正面を向く → 下半分が後ろから手前へ倒れて開く（紙は少したわむ）
     → 開ききった位置は、ダイアログの紙面とぴったり同じ。そこで本物の紙面に入れ替える
   - 閉じる：逆。下半分が後ろへ折れて、二つ折りのまま帯へ戻っていく
   - 呼び出し側（app.js）が、WebGL が使えないときや読み込みに失敗したときは、動きなしで開く */
import * as THREE from 'three';

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const ease = {
  outCubic: t => 1 - Math.pow(1 - t, 3),
  inOutCubic: t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: t => { const c = 1.35; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  inCubic: t => t * t * t,
};
const clamp01 = t => Math.max(0, Math.min(1, t));
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- 紙面を描き写す（ダイアログの中身の位置・字・線をそのまま） ---------- */
function wrapLines(ctx, text, maxW) {
  const out = []; let line = '';
  const noHead = '、。，．・：；？！ー）」』】〕｝〉》ぁぃぅぇぉっゃゅょァィゥェォッャュョ…';
  for (const ch of String(text)) {
    if (ch === '\n') { out.push(line); line = ''; continue; }
    const t = line + ch;
    if (ctx.measureText(t).width > maxW && line) {
      if (noHead.includes(ch)) { line = t; continue; } // 行頭に来てはいけない字は前の行へ
      out.push(line); line = ch;
    } else line = t;
  }
  if (line) out.push(line);
  return out;
}
function drawBorders(ctx, cs, r) {
  const side = (w, style, color, x1, y1, x2, y2, nx, ny) => {
    if (!w || style === 'none' || style === 'hidden') return;
    ctx.strokeStyle = color;
    const one = (off, lw) => { ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x1 + nx * off, y1 + ny * off); ctx.lineTo(x2 + nx * off, y2 + ny * off); ctx.stroke(); };
    if (style === 'double' && w >= 3) { one(w / 6, w / 3); one(w - w / 6, w / 3); }
    else { ctx.setLineDash(style === 'dotted' ? [1, 2] : style === 'dashed' ? [4, 3] : []); one(w / 2, w); ctx.setLineDash([]); }
  };
  side(parseFloat(cs.borderTopWidth), cs.borderTopStyle, cs.borderTopColor, r.x, r.y, r.x + r.w, r.y, 0, 1);
  side(parseFloat(cs.borderBottomWidth), cs.borderBottomStyle, cs.borderBottomColor, r.x, r.y + r.h, r.x + r.w, r.y + r.h, 0, -1);
  side(parseFloat(cs.borderLeftWidth), cs.borderLeftStyle, cs.borderLeftColor, r.x, r.y, r.x, r.y + r.h, 1, 0);
  side(parseFloat(cs.borderRightWidth), cs.borderRightStyle, cs.borderRightColor, r.x + r.w, r.y, r.x + r.w, r.y + r.h, -1, 0);
}
function paintFront(np, W, H) {
  const dpr = DPR(), cv = document.createElement('canvas');
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const base = np.getBoundingClientRect();
  ctx.fillStyle = getComputedStyle(np).backgroundColor && getComputedStyle(np).backgroundColor !== 'rgba(0, 0, 0, 0)' ? getComputedStyle(np).backgroundColor : '#f6f1e4';
  ctx.fillRect(0, 0, W, H);
  // 紙のきめ（ごく薄い点）
  ctx.globalAlpha = .05; for (let i = 0; i < W * H / 90; i++) { ctx.fillStyle = Math.random() < .5 ? '#000' : '#7a6a48'; ctx.fillRect(Math.random() * W, Math.random() * H, 1, 1); } ctx.globalAlpha = 1;
  const body = np.querySelector('.np-body'), bodyR = body ? body.getBoundingClientRect() : null;
  const rel = el => { const r = el.getBoundingClientRect(); return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }; };
  // 段の仕切り線（column-rule）：記事の段の左端がそろう所の間に縦線
  if (body) {
    const xs = [...new Set([...body.querySelectorAll('.np-sec')].map(s => Math.round(s.getBoundingClientRect().left)))].sort((a, b) => a - b);
    const br = rel(body);
    ctx.strokeStyle = '#cfc6b2'; ctx.lineWidth = 1;
    for (let i = 1; i < xs.length; i++) { const x = xs[i] - base.left - 13; ctx.beginPath(); ctx.moveTo(x, br.y + 14); ctx.lineTo(x, br.y + br.h - 6); ctx.stroke(); }
  }
  const walk = el => {
    if (el.matches('button.np-close')) return; // 閉じるボタンは紙の外のもの
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const r = rel(el);
    if (bodyR && body.contains(el) && el !== body) { const b = rel(body); if (r.y + r.h < b.y || r.y > b.y + b.h) return; }
    ctx.save();
    if (bodyR && body.contains(el) && el !== body) { const b = rel(body); ctx.beginPath(); ctx.rect(0, b.y, W, b.h); ctx.clip(); }
    const bg = cs.backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)' && el !== np) { ctx.fillStyle = bg; const rad = parseFloat(cs.borderTopLeftRadius) || 0; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(rad, r.h / 2)) : ctx.rect(r.x, r.y, r.w, r.h); ctx.fill(); }
    drawBorders(ctx, cs, r);
    const onlyText = el.childNodes.length && [...el.childNodes].every(n => n.nodeType === 3);
    if (onlyText && el.textContent.trim()) {
      // 本物の紙面の行の切れ目・位置を、1字ずつ測ってそのまま写す（入れ替わる瞬間に字がずれないように）
      ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = cs.letterSpacing === 'normal' ? '0px' : cs.letterSpacing;
      ctx.fillStyle = cs.color; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const rg = document.createRange(), lines = [];
      el.childNodes.forEach(n => {
        const str = n.textContent;
        for (let i = 0; i < str.length; i++) {
          rg.setStart(n, i); rg.setEnd(n, i + 1);
          const rr = rg.getClientRects()[0]; if (!rr || !rr.width) continue;
          const y = Math.round(rr.top + rr.height / 2 - base.top), last = lines[lines.length - 1];
          if (last && Math.abs(last.y - y) < 3) last.text += str[i];
          else lines.push({ y, x: rr.left - base.left, text: str[i] });
        }
      });
      lines.forEach(ln => { if (ln.y < H) ctx.fillText(ln.text.replace(/^\s+/, ''), ln.x, ln.y); });
    } else [...el.children].forEach(walk);
    ctx.restore();
  };
  [...np.children].forEach(walk);
  return cv;
}
// 裏の面（2ページ目）：見出しの帯と、灰色の字の行
function paintBack(W, H) {
  const dpr = DPR(), cv = document.createElement('canvas');
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.fillStyle = '#efe8d6'; ctx.fillRect(0, 0, W, H);
  const cols = 4, pad = 26, gap = 18, cw = (W - pad * 2 - gap * (cols - 1)) / cols;
  let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  for (let c = 0; c < cols; c++) {
    const x = pad + c * (cw + gap); let y = 30;
    while (y < H - 30) {
      if (rnd() < .16) { ctx.fillStyle = '#3b352a'; ctx.fillRect(x, y, cw * (.55 + rnd() * .4), 9); y += 18; }
      ctx.fillStyle = '#b9b09b'; ctx.fillRect(x, y, cw * (rnd() < .15 ? .5 + rnd() * .3 : .92 + rnd() * .08), 3.2); y += 9;
      if (rnd() < .06) { ctx.fillStyle = '#d6ccb4'; ctx.fillRect(x, y, cw, cw * .55); y += cw * .55 + 10; }
    }
    if (c) { ctx.fillStyle = '#d2c8b0'; ctx.fillRect(x - gap / 2, 24, 1, H - 48); }
  }
  return cv;
}

// 表紙（たたんだときの外側）：「朝刊」の題字だけ。下半分の裏に貼り、たたむと上下が逆さになるので、さかさまに描いておく
function paintCover(np, W, H) {
  const dpr = DPR(), cv = document.createElement('canvas'), h = H / 2;
  cv.width = Math.round(W * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.translate(0, h); ctx.scale(1, -1);
  ctx.fillStyle = '#f6f1e4'; ctx.fillRect(0, 0, W, h);
  ctx.globalAlpha = .05; for (let i = 0; i < W * h / 90; i++) { ctx.fillStyle = Math.random() < .5 ? '#000' : '#7a6a48'; ctx.fillRect(Math.random() * W, Math.random() * h, 1, 1); } ctx.globalAlpha = 1;
  const t = np.querySelector('.np-title'), cs = t ? getComputedStyle(t) : null;
  const fs = Math.min(h * .34, W * .16);
  ctx.font = `900 ${fs}px ${cs ? cs.fontFamily : 'serif'}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${fs * .3}px`;
  ctx.fillStyle = '#1c1a16'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('朝刊', W / 2 + fs * .15, h / 2);
  // 題字の上下の二重線
  const lw = Math.min(W * .62, fs * 3.6), x0 = (W - lw) / 2;
  [[h / 2 - fs * .78, 1], [h / 2 - fs * .78 - 5, 3], [h / 2 + fs * .78, 1], [h / 2 + fs * .78 + 5, 3]].forEach(([y, w]) => ctx.fillRect(x0, y, lw, w));
  return cv;
}

/* ---------- 3Dの舞台 ---------- */
// 画面の座標（左上が0、下が+）→ 3Dの座標（真ん中が0、上が+）。カメラは z の手前から見て、z=0 の面で1＝1px になる距離に置く
function makeStage(host) {
  const canvas = document.createElement('canvas'); canvas.className = 'np3d-stage'; canvas.setAttribute('aria-hidden', 'true');
  host.appendChild(canvas);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch (e) { canvas.remove(); throw e; } // WebGL が使えない端末：片づけて、呼び出し側で動きなしに
  renderer.setPixelRatio(DPR()); renderer.setSize(innerWidth, innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const fov = 32, cam = new THREE.PerspectiveCamera(fov, innerWidth / innerHeight, 10, 20000);
  cam.position.set(0, 0, (innerHeight / 2) / Math.tan(THREE.MathUtils.degToRad(fov / 2)));
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const key = new THREE.DirectionalLight(0xfff4e0, 1.5); key.position.set(-.35, .7, 1); scene.add(key);
  return { canvas, renderer, scene, cam };
}
function makePaper(stage, frontCv, backCv, coverCv, W, H) {
  const tex = cv => { const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = stage.renderer.capabilities.getMaxAnisotropy(); return t; };
  const fT = tex(frontCv), bT = tex(backCv), cT = tex(coverCv);
  const half = (v0, v1, segs) => {
    const g = new THREE.PlaneGeometry(W, H / 2, 1, segs);
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setY(i, lerp(v0, v1, uv.getY(i)));
    return g;
  };
  const matF = map => new THREE.MeshStandardMaterial({ map, roughness: .92, metalness: 0, side: THREE.FrontSide, transparent: true });
  const matB = map => new THREE.MeshStandardMaterial({ map, roughness: .95, metalness: 0, side: THREE.BackSide, transparent: true });
  const group = new THREE.Group(); stage.scene.add(group);
  // 上半分：折り目（y=0）より上
  const gTop = half(.5, 1, 1); gTop.translate(0, H / 4, 0);
  const top = new THREE.Group(); top.add(new THREE.Mesh(gTop, matF(fT)), new THREE.Mesh(gTop, matB(bT))); group.add(top);
  // 下半分：折り目を軸に回る。たわませるので縦に細かく割る
  const gBot = half(0, .5, 28); gBot.translate(0, -H / 4, 0);
  const base = Float32Array.from(gBot.attributes.position.array);
  // 中身を内側にして、下半分を手前へ折り上げる。たたんだときに見えるのは下半分の裏＝表紙
  const hinge = new THREE.Group(); hinge.position.z = .6; // 二つ折りのとき上半分とちらつかないよう、ほんの少し手前
  const gCov = new THREE.BufferGeometry(); // 形は下半分と同じ（たわみも一緒）、表紙の絵を全面に貼る
  gCov.setIndex(gBot.index); gCov.setAttribute('position', gBot.attributes.position); gCov.setAttribute('normal', gBot.attributes.normal);
  const uvc = gBot.attributes.uv.clone(); for (let i = 0; i < uvc.count; i++) uvc.setY(i, uvc.getY(i) * 2); gCov.setAttribute('uv', uvc);
  const mF = new THREE.Mesh(gBot, matF(fT)), mB = new THREE.Mesh(gCov, matB(cT)); hinge.add(mF, mB); group.add(hinge);
  // 折り目の影
  const crease = new THREE.Mesh(new THREE.PlaneGeometry(W, 14), new THREE.MeshBasicMaterial({ color: 0x3c3018, transparent: true, opacity: 0, depthWrite: false }));
  crease.position.z = .4; group.add(crease);
  const mats = [top.children[0].material, top.children[1].material, mF.material, mB.material];
  return {
    group, hinge, crease,
    // 下半分のたわみ：折り目から遠いほど大きく、手前（-z＝カメラから遠い向きの逆）へ反る
    bend(amount) {
      const p = gBot.attributes.position;
      for (let i = 0; i < p.count; i++) { const y = base[i * 3 + 1], d = clamp01(-y / (H / 2)); p.setZ(i, base[i * 3 + 2] + amount * d * d); }
      p.needsUpdate = true; gBot.computeVertexNormals();
    },
    opacity(o) { mats.forEach(m => { m.opacity = o; }); },
    dispose() { [gTop, gBot, crease.geometry].forEach(g => g.dispose()); mats.forEach(m => m.dispose()); crease.material.dispose(); fT.dispose(); bT.dispose(); cT.dispose(); gCov.dispose(); },
  };
}

/* ---------- 動き ---------- */
// 姿勢の値：x,y（画面の座標）, s（大きさ）, rx/rz（傾き）, fold（0＝開いた、1＝二つ折り）, o（濃さ）
function pose(P, W, H, k) {
  const g = P.group;
  g.position.set(k.x - innerWidth / 2, innerHeight / 2 - k.y, k.z || 0);
  g.scale.setScalar(k.s); g.rotation.set(k.rx, k.ry || 0, k.rz);
  // 二つ折り：下半分を後ろへ回す（π で上半分の真裏に重なる）
  const th = Math.PI * k.fold;
  P.hinge.rotation.x = -(th === Math.PI ? Math.PI - .001 : th); // 手前へ折り上げる向き
  P.bend(Math.sin(Math.PI * k.fold) * H * .09);
  P.crease.material.opacity = .22 * Math.min(1, k.fold * 3) + .12 * (k.creaseHold || 0);
  P.opacity(k.o);
}
// 時刻 t（ms）での姿勢。from＝帯、to＝紙面の位置
function openPose(t, from, to, W, H) {
  const A = 560, B = 820, T = A + B;
  const s0 = Math.max(.14, Math.min(.32, (from.w * .5) / W));
  const yFold = to.cy - H / 4 * 1; // 二つ折りのあいだは、見えている上半分が画面の中ほどに来るよう紙ごと下げる（画面の座標は下が+なので、紙の中心を上へ）
  if (t <= A) {
    const u = clamp01(t / A), e = ease.outBack(u), e2 = ease.outCubic(u);
    return { x: lerp(from.cx, to.cx, e2), y: lerp(from.cy + H / 4 * s0, yFold + H / 2, e) , s: lerp(s0, 1, e2), rx: lerp(-1.05, 0, e2), rz: lerp(-.22, 0, e2), fold: 1, o: Math.min(1, u * 3), creaseHold: 1 };
  }
  const u = clamp01((t - A) / B), e = ease.inOutCubic(u);
  // 表紙（下半分）が手前へめくれて下りてくる。最後に少し行きすぎて戻る
  const fold = u < .85 ? 1 - 1.03 * ease.inOutCubic(u / .85) : -.03 * (1 - ease.outCubic((u - .85) / .15));
  return { x: to.cx, y: lerp(yFold + H / 2, to.cy, e), s: 1, rx: Math.sin(u * Math.PI) * -.14, rz: 0, fold: Math.max(-.03, fold), o: 1, creaseHold: 1 - u, done: t >= T };
}
function closePose(t, from, to, W, H) {
  const A = 520, B = 480, T = A + B;
  const s0 = Math.max(.14, Math.min(.32, (from.w * .5) / W)), yFold = to.cy - H / 4;
  if (t <= A) { const u = clamp01(t / A), e = ease.inOutCubic(u); return { x: to.cx, y: lerp(to.cy, yFold + H / 2, e), s: 1, rx: Math.sin(u * Math.PI) * -.06, rz: 0, fold: e, o: 1, creaseHold: u }; }
  const u = clamp01((t - A) / B), e = ease.inCubic(u);
  return { x: lerp(to.cx, from.cx, e), y: lerp(yFold + H / 2, from.cy + H / 4 * s0, e), s: lerp(1, s0, e), rx: lerp(0, -1.05, e), rz: lerp(0, -.22, e), fold: 1, o: 1 - clamp01((u - .55) / .45), creaseHold: 1, done: t >= T };
}

// play：dialog（開いた状態）と、帯のボタンの位置から動きを作る。mode = 'open' | 'close'。at を渡すと、その時刻の形で止める（確認用）
export function play(dialog, mode, { at = null } = {}) {
  const np = dialog.querySelector(':scope > .np');
  const r = np.getBoundingClientRect(), b = document.getElementById('paperOpen').getBoundingClientRect();
  const W = r.width, H = r.height;
  const to = { cx: r.left + W / 2, cy: r.top + H / 2 }, from = { cx: b.left + b.width / 2, cy: b.top + b.height / 2, w: b.width };
  const front = paintFront(np, W, H), back = paintBack(W, H), cover = paintCover(np, W, H);
  const stage = makeStage(dialog), P = makePaper(stage, front, back, cover, W, H);
  const fn = mode === 'open' ? openPose : closePose;
  const draw = t => { const k = fn(t, from, to, W, H); pose(P, W, H, k); stage.renderer.render(stage.scene, stage.cam); return k; };
  const cleanup = () => { P.dispose(); stage.renderer.dispose(); stage.canvas.remove(); };
  if (at != null) { draw(at); return { done: new Promise(() => {}), cancel: cleanup, stage }; }
  let raf = 0, t0 = 0, cancelled = false, resolve;
  const done = new Promise(res => { resolve = res; });
  const tick = now => {
    if (cancelled) return;
    if (!t0) t0 = now;
    const k = draw(now - t0);
    if (k.done) { clearTimeout(guard); cancelled = true; resolve(true); return; }
    raf = requestAnimationFrame(tick);
  };
  draw(0); raf = requestAnimationFrame(tick);
  // 見えていないタブでは画面の書き換え（requestAnimationFrame）が止まるので、時間がたったら必ず終える（開いたまま・閉じないまま残らないように）
  const T = mode === 'open' ? 1400 : 1000;
  const guard = setTimeout(() => { if (!cancelled) { cancelled = true; cancelAnimationFrame(raf); draw(T); resolve(true); } }, T + 600);
  return { done, stage, cancel() { cancelled = true; clearTimeout(guard); cancelAnimationFrame(raf); resolve(false); }, cleanup };
}
