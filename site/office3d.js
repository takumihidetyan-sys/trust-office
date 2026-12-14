/* みんなのオフィス 3D表示
   - 2D（app.js）が動かしている7人の位置・向き・吹き出し・持ち物を、そのまま3Dで描く
     （1日の流れや出来事は2Dと同じものを見ているので、2Dと3Dで食い違わない）
   - 部屋は2Dと同じ 25×20 マス。マス1つ = 3Dの1。x = 2Dの gx、z = 2Dの gy
   - ドラッグで回転、ピンチ／ホイールで拡大縮小、右ドラッグ（2本指）で移動
   - 3D表示のときだけ読み込む（2Dのときは Three.js を読まない） */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CAST as VCAST, build, S } from './office3d-cast.js';

const K = 1.8;             // キャラの大きさ（ボクセルの試作の何倍か）
const WALL_H = 3.0;        // 壁の高さ
const DESK_H = 0.5, DESK_W = 1.8, DESK_D = 1.25;
const SEAT_H = 0.4;        // 椅子の座面の高さ
const SEAT_BACK = 0.42;    // 座っているときは机から少し離す（体が机にめり込まないように）
const SOFA_SEAT = 0.3;

export function mount(kit, host) {
  const W = kit.world;
  const GX = W.GX, GY = W.GY;
  const canvas = host.querySelector('canvas');
  const labels = host.querySelector('.o3-labels');

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true }); // 使えない端末では例外になる（呼び出し側で2Dに戻す）
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0f1a30');

  /* ---------- カメラ ---------- */
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 200);
  const CENTER = new THREE.Vector3(GX / 2, 0.8, GY / 2);
  const DIR = new THREE.Vector3(1, 1.08, 1).normalize(); // 2Dと同じ、右手前の斜め上から見下ろす
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = false;
  controls.minDistance = 5;
  controls.maxDistance = 80;
  controls.minPolarAngle = 0.15;
  controls.maxPolarAngle = Math.PI * 0.47;
  // 部屋の角（床と壁の上）がぜんぶ画面に入る距離を探す
  const CORNERS = [];
  for (const x of [0, GX]) for (const z of [0, GY]) for (const y of [0, WALL_H]) if (!(y && x && z)) CORNERS.push(new THREE.Vector3(x, y, z)); // 手前の角には壁がない
  CORNERS.push(new THREE.Vector3(0, WALL_H + 2.6, 0)); // 奥の角（会議室）の上に、名札と吹き出しが入るすき間を空ける
  // 「正面」：部屋の角がぜんぶ入り、画面のまん中に来るように、見る点と距離を何度か直す
  function home() {
    const tg = CENTER.clone(); let d = 40;
    for (let i = 0; i < 8; i++) {
      camera.position.copy(tg).addScaledVector(DIR, d); camera.lookAt(tg); camera.updateMatrixWorld();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      CORNERS.forEach(c => { const p = c.clone().project(camera); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); });
      const cz = tg.clone().project(camera).z;
      tg.copy(new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, cz).unproject(camera));
      d *= Math.max((x1 - x0) / 1.9, (y1 - y0) / 1.8);
    }
    controls.target.copy(tg);
    camera.position.copy(tg).addScaledVector(DIR, d);
    controls.update();
  }

  /* ---------- 光 ---------- */
  const hemi = new THREE.HemisphereLight('#fffaf0', '#d8c6a4', 2.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff6e8', 2.2);
  sun.position.set(GX / 2 + 10, 22, GY / 2 + 14);
  sun.target.position.copy(CENTER);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -19, right: 19, top: 19, bottom: -19, near: 1, far: 70 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.03;
  scene.add(sun, sun.target);

  /* ---------- 道具 ---------- */
  const mat = (color, opt = {}) => new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.85, metalness: 0 }, opt));
  function box(w, h, d, color, opt = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), opt.material || mat(color));
    m.castShadow = opt.cast !== false; m.receiveShadow = true;
    return m;
  }
  // 床の上の (x0..x1, z0..z1) に高さ h の箱を置く
  function boxAt(x0, z0, w, d, h, color, y0 = 0, opt) { const m = box(w, h, d, color, opt); m.position.set(x0 + w / 2, y0 + h / 2, z0 + d / 2); scene.add(m); return m; }
  function canvasTex(w, h, draw, nearest = false) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    if (nearest) { t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
    t.redraw = () => { draw(c.getContext('2d'), w, h); t.needsUpdate = true; };
    t.redraw();
    return t;
  }
  // 壁に貼る板。side 'R' は奥の壁（z=0、手前向き）、'L' は左の壁（x=0、右向き）
  function onWall(side, t0, len, y0, h, material) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len, h), material);
    if (side === 'R') m.position.set(t0 + len / 2, y0 + h / 2, 0.02);
    else { m.position.set(0.02, y0 + h / 2, t0 + len / 2); m.rotation.y = Math.PI / 2; }
    m.receiveShadow = true;
    scene.add(m); return m;
  }
  const place = (o, x, y, z) => { o.position.set(x, y, z); return o; };
  const hexMix = (a, b, k) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), k).getHexString();

  /* ---------- 床（2Dと同じ部屋の色分け・ラグ・境目の点線・部屋の名前） ---------- */
  const PX = 32;
  let floorDay = false; // 朝モードの明るい床か
  const floorTex = canvasTex(GX * PX, GY * PX, (c) => {
    const FL = floorDay ? W.FLOOR_DAY : W.FLOOR;
    for (let gx = 0; gx < GX; gx++) for (let gy = 0; gy < GY; gy++) {
      c.fillStyle = FL[W.zoneOf(gx + 0.5, gy + 0.5)][(gx + gy) % 2];
      c.fillRect(gx * PX, gy * PX, PX, PX);
    }
    const r = (x0, y0, x1, y1) => [x0 * PX, y0 * PX, (x1 - x0) * PX, (y1 - y0) * PX];
    c.fillStyle = 'rgba(44,201,181,.07)'; c.fillRect(...r(8.4, 4.6, 24.75, 22.6));
    c.strokeStyle = 'rgba(44,201,181,.4)'; c.lineWidth = 3; c.strokeRect(...r(8.4, 4.6, 24.75, 22.6));
    c.strokeStyle = 'rgba(44,201,181,.2)'; c.lineWidth = 2; c.strokeRect(...r(8.9, 5.1, 24.25, 22.1));
    c.setLineDash([10, 8]); c.strokeStyle = 'rgba(125,200,225,.32)'; c.lineWidth = 3;
    const seg = (a, b) => { c.beginPath(); c.moveTo(a[0] * PX, a[1] * PX); c.lineTo(b[0] * PX, b[1] * PX); c.stroke(); };
    seg([8.1, 0], [8.1, 5.75]); seg([0, 8.1], [5.5, 8.1]);
    seg([0, 18.4], [3.25, 18.4]); seg([5, 21], [5, 24]);
    seg([23.75, 0], [23.75, 4.25]); seg([26, 6.9], [30, 6.9]);
    seg([25, 18.4], [25, 19.75]); seg([26.9, 18.4], [30, 18.4]);
    c.setLineDash([]);
    c.fillStyle = floorDay ? 'rgba(20,80,100,.45)' : 'rgba(190,235,240,.5)'; c.font = `bold ${PX * 0.62}px sans-serif`; c.textAlign = 'center';
    [['会議室', 3.0, 7.4], ['休憩室', 3.0, 23.4], ['資料室・保管室', 26.9, 6.4]].forEach(([s, x, y]) => c.fillText(s, x * PX, y * PX));
    // 玄関マット
    c.fillStyle = '#1f6f68'; c.fillRect(...r(28.3, 20.3, 29.8, 21.9));
  });
  floorTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(GX, GY), mat('#fff', { map: floorTex }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(GX / 2, 0, GY / 2); floor.receiveShadow = true;
  scene.add(floor);
  const slab = boxAt(-0.25, -0.25, GX + 0.25, GY + 0.25, 0.3, '#1a2745', -0.31, { cast: false }); // 床の厚み（床の面より少し下）

  /* ---------- 壁 ---------- */
  const WT = 0.25;
  const wallR = boxAt(-WT, -WT, GX + WT, WT, WALL_H, '#24345a', 0);  // 奥の壁
  const wallL = boxAt(-WT, 0, WT, GY, WALL_H, '#1f2e50', 0);         // 左の壁
  boxAt(0, 0, GX, 0.06, 0.22, '#2c8c80', 0, { cast: false });       // 幅木（ティール）
  boxAt(0, 0, 0.06, GY, 0.22, '#2c8c80', 0, { cast: false });
  const capR = boxAt(-WT, -WT, GX + WT, WT, 0.12, '#3a5688', WALL_H);  // 壁の上のふち
  const capL = boxAt(-WT, 0, WT, GY, 0.12, '#3a5688', WALL_H);
  // 朝（白い壁・明るい床）と夜（濃紺）の色を入れかえる
  function setDayLook(day) {
    if (day === floorDay) return;
    floorDay = day; floorTex.redraw();
    wallR.material.color.set(day ? '#e8edf3' : '#24345a'); wallL.material.color.set(day ? '#dce3ec' : '#1f2e50');
    capR.material.color.set(day ? '#c6d2df' : '#3a5688'); capL.material.color.set(day ? '#c6d2df' : '#3a5688');
    slab.material.color.set(day ? '#b9c5d3' : '#1a2745');
  }

  // 窓（大きな窓。外の景色は2Dと同じ絵：昼は青空、夜は福岡の夜景）
  const WIN_Y = 0.7, WIN_H3 = 1.95;
  const viewTexs = [];
  let viewT = null;
  W.WINDOWS.forEach(([side, t0, len]) => {
    const tex = canvasTex(Math.round(len * 110), Math.round(WIN_H3 * 110), (c, w, h) => { if (viewT) W.drawView(c, 0, 0, w, h, viewT); });
    viewTexs.push(tex);
    onWall(side, t0, len, WIN_Y, WIN_H3, new THREE.MeshBasicMaterial({ map: tex }));
    const frame = (a, b, w, h) => { // 窓わく（壁から少し出す）
      const m = box(side === 'R' ? w : 0.06, h, side === 'R' ? 0.06 : w, '#e9f1fb', { cast: false });
      if (side === 'R') m.position.set(a, b, 0.05); else m.position.set(0.05, b, a);
      scene.add(m);
    };
    const yc = WIN_Y + WIN_H3 / 2;
    frame(t0 + len / 2, WIN_Y, len + 0.12, 0.07); frame(t0 + len / 2, WIN_Y + WIN_H3, len + 0.12, 0.07);
    frame(t0, yc, 0.07, WIN_H3); frame(t0 + len, yc, 0.07, WIN_H3); frame(t0 + len / 3, yc, 0.04, WIN_H3); frame(t0 + len * 2 / 3, yc, 0.04, WIN_H3);
    const sill = box(side === 'R' ? len + 0.3 : 0.18, 0.06, side === 'R' ? 0.18 : len + 0.3, '#3a5688');
    if (side === 'R') sill.position.set(t0 + len / 2, WIN_Y - 0.05, 0.09); else sill.position.set(0.09, WIN_Y - 0.05, t0 + len / 2);
    scene.add(sill);
  });

  // 掲示板（朝刊を貼る場所）
  let boardHasToday = null;
  const boardTex = canvasTex(520, 120, (c, w, h) => {
    c.fillStyle = '#2c4370'; c.fillRect(0, 0, w, h);
    c.fillStyle = '#22355a'; c.fillRect(4, 4, w - 8, h - 8);
    c.strokeStyle = 'rgba(44,201,181,.6)'; c.lineWidth = 2; c.strokeRect(5, 5, w - 10, h - 10);
    c.fillStyle = '#fffdf4'; c.fillRect(20, 16, 104, 84);
    c.fillStyle = '#24304f'; c.font = 'bold 20px sans-serif'; c.fillText('朝刊', 28, 40);
    c.fillStyle = boardHasToday ? '#7d8597' : '#d8d2c4';
    for (let i = 0; i < 4; i++) c.fillRect(28, 52 + i * 12, 80 - (i % 2) * 20, 4);
    c.fillStyle = '#e66'; c.beginPath(); c.arc(72, 16, 5, 0, 7); c.fill();
    c.fillStyle = '#fff6d6'; c.fillRect(140, 20, 52, 44); c.fillStyle = '#e9f3ff'; c.fillRect(204, 28, 44, 52);
    c.fillStyle = '#5a8'; c.beginPath(); c.arc(166, 20, 4, 0, 7); c.fill();
    c.fillStyle = '#58a'; c.beginPath(); c.arc(226, 28, 4, 0, 7); c.fill();
    c.fillStyle = '#8eeee0'; c.font = 'bold 18px sans-serif'; c.fillText('掲示板', w - 76, h - 16);
  });
  onWall('R', 7.75, 5.2, 1.15, 1.2, mat('#fff', { map: boardTex }));

  // 時計
  let clockMin = -1, clockT = null;
  const clockTex = canvasTex(128, 128, (c, w) => {
    c.clearRect(0, 0, w, w);
    c.fillStyle = '#f4f7fb'; c.strokeStyle = '#2cc9b5'; c.lineWidth = 9;
    c.beginPath(); c.arc(64, 64, 56, 0, 7); c.fill(); c.stroke();
    if (!clockT) return;
    const a1 = (clockT.h % 12 + clockT.mi / 60) / 12 * Math.PI * 2, a2 = clockT.mi / 60 * Math.PI * 2;
    c.strokeStyle = '#24304f'; c.lineCap = 'round';
    c.lineWidth = 8; c.beginPath(); c.moveTo(64, 64); c.lineTo(64 + Math.sin(a1) * 28, 64 - Math.cos(a1) * 28); c.stroke();
    c.lineWidth = 5; c.beginPath(); c.moveTo(64, 64); c.lineTo(64 + Math.sin(a2) * 42, 64 - Math.cos(a2) * 42); c.stroke();
  });
  onWall('R', 21.0, 0.95, 1.85, 0.95, mat('#fff', { map: clockTex, transparent: true }));

  // 資料室の壁の棚
  const shelfTex = canvasTex(500, 240, (c, w) => {
    c.clearRect(0, 0, w, 240);
    for (let row = 0; row < 3; row++) {
      const y = row * 80;
      c.fillStyle = '#3a5688'; c.fillRect(0, y + 64, w, 12);
      let x = 6, k = row * 7;
      while (x < w - 16) { const bw = 14 + (k * 7) % 12; c.fillStyle = ['#7b4a8f', '#c96f4a', '#4a7b8f', '#d9b44a', '#5f8f4a', '#8f4a5f'][k % 6]; c.fillRect(x, y + 14 + (k % 3) * 4, bw, 50 - (k % 3) * 4); x += bw + 3; k++; }
    }
  });
  onWall('R', 24.25, 5.0, 0.6, 2.2, mat('#fff', { map: shelfTex, transparent: true }));

  // 休憩室のポスター
  const posterTex = canvasTex(80, 96, (c) => {
    c.fillStyle = '#fff6e6'; c.fillRect(0, 0, 80, 96); c.strokeStyle = '#c9a77c'; c.lineWidth = 4; c.strokeRect(2, 2, 76, 92);
    c.fillStyle = '#e8873a'; c.beginPath(); c.arc(40, 38, 20, 0, 7); c.fill();
    c.fillStyle = '#5b4126'; c.font = 'bold 14px sans-serif'; c.textAlign = 'center'; c.fillText('きゅうけい', 40, 84);
  });
  onWall('L', 23.1, 0.8, 1.3, 0.96, mat('#fff', { map: posterTex }));

  /* ---------- 家具 ---------- */
  // 会議テーブル（画面に対して横長。2Dと同じ位置・向き）
  const table = new THREE.Group();
  const tbl = box(9.8 * Math.SQRT1_2, 0.42, 2.6 * Math.SQRT1_2, '#e9edf2'); tbl.position.y = 0.21; table.add(tbl);
  table.position.set(W.MEET_C[0], 0, W.MEET_C[1]); table.rotation.y = Math.PI / 4;
  scene.add(table);
  const cake = new THREE.Group();
  cake.add(place(box(0.42, 0.22, 0.42, '#ffffff'), 0, 0.53, 0));
  cake.add(place(box(0.42, 0.06, 0.42, '#f39ab0'), 0, 0.67, 0));
  const cherry = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), mat('#e33')); cherry.position.y = 0.76; cake.add(cherry);
  cake.position.set(W.MEET_C[0], 0, W.MEET_C[1]); scene.add(cake);

  // ソファとローテーブル（休憩室）
  boxAt(0.1, 18.75, 0.35, 4.2, 0.68, '#2a8a80');
  boxAt(0.35, 18.75, 0.85, 4.2, SOFA_SEAT, '#33a195');
  boxAt(0.35, 18.75, 0.85, 0.22, 0.5, '#2a8a80');
  boxAt(0.35, 22.73, 0.85, 0.22, 0.5, '#2a8a80');
  boxAt(3.75, 20.4, 0.7, 0.9, 0.24, '#e9edf2');
  // ウォーターサーバー
  boxAt(3.9, 18.5, 0.55, 0.55, 0.7, '#f4f6f8');
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.42, 16), mat('#78bef0', { transparent: true, opacity: 0.85, roughness: 0.3 }));
  bottle.position.set(4.175, 0.91, 18.775); scene.add(bottle);
  // 観葉植物
  W.PLANTS.forEach(([x, z]) => {
    boxAt(x - 0.22, z - 0.22, 0.44, 0.44, 0.32, '#c96f4a');
    [[0, 0.75, 0, 0.32], [-0.18, 0.55, 0.05, 0.24], [0.17, 0.58, -0.05, 0.24]].forEach(([dx, y, dz, r]) => {
      const l = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 0), mat('#4f9a4f', { flatShading: true }));
      l.position.set(x + dx, y, z + dz); l.castShadow = true; scene.add(l);
    });
  });
  // コピー機
  boxAt(W.COPIER[0] - 0.4, W.COPIER[1] - 0.4, 0.8, 0.8, 0.6, '#e9edf2');
  boxAt(W.COPIER[0] + 0.15, W.COPIER[1] + 0.3, 0.12, 0.12, 0.02, '#5cc28a', 0.6, { cast: false });
  // 承認待ちの棚（v10）：未着手の依頼書を、承認が出るまで置いておく（2Dと同じ場所）
  const [pbx, pbz, pbw, pbd] = W.PENDING_BOX, PB_H = 0.55;
  boxAt(pbx, pbz, pbw, pbd, PB_H, '#d8b98c');
  const pendPapers = new THREE.Group(); scene.add(pendPapers);
  let pendN = -1;
  function setPending(n) {
    if (n === pendN) return; pendN = n;
    pendPapers.clear();
    for (let i = 0; i < Math.min(n, 6); i++) pendPapers.add(place(box(pbw - 0.26, 0.035, pbd - 0.6, i % 2 ? '#f4f1ea' : '#ffffff'), pbx + pbw / 2, PB_H + 0.02 + i * 0.045, pbz + pbd / 2 + (i % 2) * 0.05));
  }
  // 資料室の書類棚（トロフィー置き場）
  boxAt(25.25, 4.25, 3.6, 0.7, 0.9, '#3a5688');
  const trophies = new THREE.Group(); scene.add(trophies);
  let trophyN = -1;
  function setTrophies(n) {
    if (n === trophyN) return; trophyN = n;
    trophies.clear();
    for (let i = 0; i < Math.min(n, 12); i++) {
      const g = new THREE.Group();
      g.add(place(box(0.14, 0.05, 0.14, '#e8b923'), 0, 0.025, 0));
      g.add(place(box(0.04, 0.08, 0.04, '#e8b923'), 0, 0.09, 0));
      g.add(place(box(0.16, 0.12, 0.16, '#f2c94c'), 0, 0.19, 0));
      g.position.set(25.5 + i * 0.28, 0.9, 4.6); trophies.add(g);
    }
  }
  // 玄関のドア（右の端）
  boxAt(29.9, 20.2, 0.12, 1.8, 2.35, '#2c4370');
  boxAt(29.84, 20.35, 0.1, 1.5, 2.2, '#3a5688');
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), mat('#e8c35a', { metalness: 0.4, roughness: 0.4 }));
  knob.position.set(29.78, 1.1, 20.6); scene.add(knob);
  // 季節の飾り（12月はクリスマスツリー）
  const xmas = new THREE.Group();
  [[0.75, 0.95, 0.55], [0.58, 0.8, 1.05], [0.4, 0.62, 1.5]].forEach(([r, h, y]) => {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, h, 8), mat('#2f7d4a', { flatShading: true }));
    cone.position.y = y; cone.castShadow = true; xmas.add(cone);
  });
  xmas.add(place(box(0.14, 0.2, 0.14, '#7a5232'), 0, 0.1, 0));
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.12), mat('#ffd95a', { emissive: '#ffcc33', emissiveIntensity: 0.5 }));
  star.position.y = 1.9; xmas.add(star);
  [['#e33', 0.3, 0.8, 0.45], ['#39f', -0.32, 0.95, 0.3], ['#fc3', 0.1, 1.25, 0.42], ['#e33', -0.2, 1.4, -0.25]].forEach(([c, x, y, z]) => {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), mat(c)); b.position.set(x, y, z); xmas.add(b);
  });
  xmas.position.set(22.8, 0, 1.0); scene.add(xmas);

  // 机と椅子（7人分）
  const desks = {};
  W.DESK_CAST.forEach(c => { // 机のあるキャラだけ（Obsidianくんは保管庫の書類棚が居場所）
    const g = new THREE.Group(); g.position.set(c.desk[0], 0, c.desk[1]); scene.add(g);
    const boss = c.id === 'chibishiba';
    const DW = boss ? 2.2 : DESK_W, DD = boss ? 1.4 : DESK_D;
    const top = box(DW, 0.06, DD, boss ? '#6b4429' : '#fbfcfd'); top.position.y = DESK_H - 0.03; g.add(top);
    const body = box(DW - 0.1, DESK_H - 0.06, DD - 0.25, boss ? '#4e301c' : '#d9dee6'); body.position.set(0, (DESK_H - 0.06) / 2, 0.08); g.add(body); // 前に板、後ろは足が入る
    const matTop = box(DW - 0.2, 0.01, DD - 0.24, boss ? '#1f4a3e' : hexMix('#fbfcfd', c.color, 0.25), { cast: false }); matTop.position.y = DESK_H + 0.005; g.add(matTop);
    if (boss) { // 代表の机：金の縁取り・引き出しの取っ手・緑のランプ・盆栽・えんじの敷物
      const gold = '#e2b443';
      [[0, DD / 2], [0, -DD / 2]].forEach(([x, z]) => { const e = box(DW + 0.02, 0.03, 0.03, gold, { cast: false }); e.position.set(x, DESK_H + 0.005, z); g.add(e); });
      [[DW / 2, 0], [-DW / 2, 0]].forEach(([x, z]) => { const e = box(0.03, 0.03, DD + 0.02, gold, { cast: false }); e.position.set(x, DESK_H + 0.005, z); g.add(e); });
      const fz = 0.08 + (DD - 0.25) / 2 + 0.005;
      const line = box(DW - 0.2, 0.02, 0.01, gold, { cast: false }); line.position.set(0, DESK_H * 0.3, fz); g.add(line);
      [-0.5, 0.5].forEach(x => { const h = box(0.16, 0.03, 0.03, gold, { cast: false }); h.position.set(x, DESK_H * 0.62, fz + 0.01); g.add(h); });
      const lp = box(0.04, 0.36, 0.04, gold); lp.position.set(-DW / 2 + 0.25, DESK_H + 0.18, -DD / 2 + 0.3); g.add(lp);
      const lb = box(0.2, 0.03, 0.14, gold); lb.position.set(-DW / 2 + 0.25, DESK_H + 0.015, -DD / 2 + 0.3); g.add(lb);
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.16, 0.11, 14, 1, true), mat('#1f6b4e', { side: THREE.DoubleSide }));
      shade.position.set(-DW / 2 + 0.25, DESK_H + 0.38, -DD / 2 + 0.3); g.add(shade);
      const pot = box(0.2, 0.08, 0.14, '#3a2a20'); pot.position.set(-DW / 2 + 0.3, DESK_H + 0.04, DD / 2 - 0.3); g.add(pot);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), mat('#2f7a4a')); leaf.scale.y = 0.6; leaf.position.set(-DW / 2 + 0.3, DESK_H + 0.17, DD / 2 - 0.3); g.add(leaf);
      const rug = box(3.15, 0.012, 2.9, '#5a1f2b', { cast: false }); rug.receiveShadow = true; rug.position.set(-0.12, 0.006, -0.3); g.add(rug);
      const rugIn = box(2.75, 0.014, 2.5, '#5a1f2b', { cast: false }); rugIn.position.set(-0.12, 0.007, -0.3); g.add(rugIn);
      [[0, 1.45], [0, -1.45]].forEach(([x, z]) => { const e = box(3.15, 0.016, 0.05, gold, { cast: false }); e.position.set(-0.12 + x, 0.008, -0.3 + z); g.add(e); });
      [[1.575, 0], [-1.575, 0]].forEach(([x, z]) => { const e = box(0.05, 0.016, 2.9, gold, { cast: false }); e.position.set(-0.12 + x, 0.008, -0.3 + z); g.add(e); });
    }
    const screenMat = new THREE.MeshStandardMaterial({ color: '#3b4a6b', emissive: '#000000', roughness: 0.5 });
    if (c.id === 'claude') { // ノートパソコン
      const base = box(0.56, 0.03, 0.38, '#c7ccd4'); base.position.set(-0.35, DESK_H + 0.015, -0.12); g.add(base);
      const lid = new THREE.Group(); lid.position.set(-0.35, DESK_H + 0.03, 0.07); lid.rotation.x = 0.35;
      const lb = box(0.56, 0.38, 0.025, '#c7ccd4'); lb.position.y = 0.19; lid.add(lb);
      const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.32), screenMat); sc.position.set(0, 0.19, -0.014); sc.rotation.y = Math.PI; lid.add(sc);
      g.add(lid);
      // ランプ
      const pole = box(0.03, 0.42, 0.03, '#555'); pole.position.set(DESK_W / 2 - 0.2, DESK_H + 0.21, -DESK_D / 2 + 0.25); g.add(pole);
      const shade = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.14, 14, 1, true), mat('#8a8a8a', { side: THREE.DoubleSide }));
      shade.position.set(DESK_W / 2 - 0.2, DESK_H + 0.46, -DESK_D / 2 + 0.25); g.add(shade);
      const lamp = new THREE.PointLight('#ffd36b', 0, 4.5, 1.6); lamp.position.set(DESK_W / 2 - 0.2, DESK_H + 0.35, -DESK_D / 2 + 0.25); g.add(lamp);
      desks[c.id] = { screenMat, lamp, shade };
    } else { // モニター（座る人の方を向く。こちらからは裏側が見える）
      const MX = 0.3; // 座る人の右前に置く（顔を隠さない）
      const stand = box(0.06, 0.1, 0.06, '#2b3440'); stand.position.set(MX, DESK_H + 0.05, -0.2); g.add(stand);
      const mon = box(0.56, 0.34, 0.04, '#2b3440'); mon.position.set(MX, DESK_H + 0.26, -0.2); mon.rotation.y = 0.35; g.add(mon);
      const sc = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.28), screenMat); sc.position.set(MX - 0.008, DESK_H + 0.26, -0.222); sc.rotation.y = Math.PI + 0.35; g.add(sc);
      desks[c.id] = { screenMat };
    }
    if (c.id === 'chibishiba') { // 「代表」プレート
      const tex = canvasTex(160, 64, (x, w, h) => {
        x.fillStyle = '#d4a52c'; x.fillRect(0, 0, w, h); x.strokeStyle = '#8a6a12'; x.lineWidth = 6; x.strokeRect(3, 3, w - 6, h - 6);
        x.fillStyle = '#3a2a00'; x.font = 'bold 38px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('代表', w / 2, h / 2 + 2);
      });
      const pl = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.25, 0.05), [mat('#d4a52c'), mat('#d4a52c'), mat('#d4a52c'), mat('#d4a52c'), mat('#fff', { map: tex }), mat('#d4a52c')]);
      pl.position.set(0.45, DESK_H + 0.14, 0.3); pl.rotation.x = -0.25; pl.castShadow = true; g.add(pl);
    }
    // 椅子（背もたれは座る人の後ろ）
    const [sx, sz] = W.seatOf(c);
    // 3Dでは机の真後ろ（左右の真ん中）に置く。2Dの席は斜め後ろなので、横のずれを消す
    const ch = new THREE.Group(); ch.position.set(c.desk[0], 0, sz - SEAT_BACK); scene.add(ch);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, SEAT_H - 0.05, 8), mat('#2d3542')); leg.position.y = (SEAT_H - 0.05) / 2; ch.add(leg);
    const foot = box(0.6, 0.04, 0.6, '#2d3542'); foot.position.y = 0.03; foot.rotation.y = Math.PI / 4; ch.add(foot);
    const seat = box(0.95, 0.09, 0.75, c.color); seat.position.y = SEAT_H - 0.045; ch.add(seat);
    const back = box(boss ? 1.1 : 1.0, boss ? 1.05 : 0.7, 0.12, c.color); back.position.set(0, SEAT_H + (boss ? 0.56 : 0.38), -0.42); ch.add(back);
    if (boss) { // 背の高い革の椅子に金の縁
      const gold = '#e2b443';
      const tp = box(1.12, 0.04, 0.14, gold); tp.position.set(0, SEAT_H + 1.09, -0.42); ch.add(tp);
      [-1, 1].forEach(s2 => { const sd2 = box(0.04, 1.05, 0.14, gold); sd2.position.set(s2 * 0.56, SEAT_H + 0.56, -0.42); ch.add(sd2); });
    }
    [-1, 1].forEach(s => { const arm = box(0.07, 0.06, 0.5, '#2d3542'); arm.position.set(s * 0.6, SEAT_H + 0.24, -0.05); ch.add(arm); const st = box(0.04, 0.22, 0.04, '#2d3542'); st.position.set(s * 0.6, SEAT_H + 0.11, -0.2); ch.add(st); });
  });

  /* ---------- 7人 ---------- */
  const actors = W.actors.map(a => {
    const info = VCAST.find(v => v.id === a.c.id);
    const m = build(info);
    const holder = new THREE.Group();
    m.root.scale.setScalar(K);
    holder.add(m.root); scene.add(holder);
    // それぞれ自分の材質を持つ（玄関で薄くなるため）
    const own = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 });
    m.root.traverse(o => { if (o.isMesh) o.material = own; });
    const head = new THREE.Object3D(); head.position.y = m.def.top * S; m.bodyG.add(head);
    const bb = new THREE.Box3().setFromObject(m.root);
    const hipY = m.legL ? m.legL.position.y * K : 0.3;
    // 手に持つもの
    const carry = {};
    const hand = new THREE.Group(); hand.position.set(0, 12 * S, 9 * S); m.bodyG.add(hand);
    const sheet = (w, h, col) => { const p = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.4 * S), mat(col)); p.castShadow = true; return p; };
    carry.paper = new THREE.Group(); carry.paper.add(sheet(8 * S, 6 * S, '#f7f3ea')); { const ln = sheet(5 * S, 1 * S, '#24304f'); ln.position.set(-0.5 * S, 1.5 * S, 0.3 * S); carry.paper.add(ln); }
    carry.letter = new THREE.Group(); carry.letter.add(sheet(8 * S, 5.5 * S, '#fffaf0')); { const se = sheet(1.6 * S, 1.6 * S, '#e85a5a'); se.position.z = 0.3 * S; carry.letter.add(se); }
    carry.doc = new THREE.Group(); carry.doc.add(sheet(6.5 * S, 8 * S, '#ffffff')); { const hd = sheet(6.5 * S, 1.6 * S, '#6a6ee8'); hd.position.set(0, 3.2 * S, 0.3 * S); carry.doc.add(hd); }
    carry.cake = new THREE.Group(); { const b = new THREE.Mesh(new THREE.BoxGeometry(7 * S, 4 * S, 6 * S), mat('#ffffff')); const t = new THREE.Mesh(new THREE.BoxGeometry(7 * S, 1.2 * S, 6 * S), mat('#f39ab0')); t.position.y = 2.6 * S; const ch = new THREE.Mesh(new THREE.SphereGeometry(1.1 * S, 8, 6), mat('#e33')); ch.position.y = 4 * S; carry.cake.add(b, t, ch); }
    carry.cup = new THREE.Group(); { const b = new THREE.Mesh(new THREE.CylinderGeometry(2.2 * S, 1.9 * S, 4.4 * S, 12), mat('#ffffff')); const t = new THREE.Mesh(new THREE.CylinderGeometry(2.0 * S, 2.0 * S, 0.3 * S, 12), mat('#7a4a2a')); t.position.y = 2.1 * S; carry.cup.add(b, t); }
    Object.values(carry).forEach(o => { o.visible = false; hand.add(o); });
    // 影（足もとの丸）
    const blob = new THREE.Mesh(new THREE.CircleGeometry(0.42, 20), new THREE.MeshBasicMaterial({ color: '#3c2814', transparent: true, opacity: 0.16, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2; blob.position.y = 0.012; scene.add(blob);
    // 名札・吹き出し
    const tag = document.createElement('div'); tag.className = 'o3-tag'; labels.appendChild(tag);
    tag.addEventListener('click', () => window.__officeKit && window.__officeKit.openCard && window.__officeKit.openCard(a.c.id)); // 名札を押すと説明カード
    const bubble = document.createElement('div'); bubble.className = 'o3-bubble'; labels.appendChild(bubble);
    holder.userData.actorId = a.c.id; // 体を押したとき、だれかを見分ける
    return { a, m, holder, own, head, hipY, minZ: bb.min.z, carry, blob, tag, bubble, face: Math.PI / 4, ph: a.c.desk[0] * 1.7 + a.c.desk[1] };
  });

  // 机のタスクの数・出来事の札（DOM）
  const badges = {};
  W.CAST.forEach(c => { const b = document.createElement('div'); b.className = 'o3-badge'; labels.appendChild(b); badges[c.id] = b; });
  const signEls = new Map();
  let pendEl = null;

  /* ---------- 時刻で変わるもの（1分に1回） ---------- */
  let lastKey = '';
  function updateWorld(t, now) {
    const st = W.getState();
    const key = [t.h, t.mi, W.isNight(t), W.isDusk(t), W.lightMode(), W.weatherKey(), st.trophies, (st.newspaper || {}).date].join('|');
    if (key !== lastKey) {
      lastKey = key;
      if (!viewT || Math.floor(t.min / 5) !== Math.floor(viewT.min / 5) || t.ymd !== viewT.ymd || key.split('|').slice(2, 5).join() !== (viewT.k || '')) {
        viewT = Object.assign({}, t, { k: key.split('|').slice(2, 5).join() }); viewTexs.forEach(x => x.redraw());
      }
      const night = W.isNight(t), dusk = W.isDusk(t) || (W.isDark(t) && !night), day = !W.isDark(t);
      setDayLook(day);
      hemi.intensity = night ? 1.35 : dusk ? 1.6 : 1.85; // 夜も少し明るく（2026-12-15） // 朝は白い壁・床が白っぽくならないよう、少し控えめ
      sun.intensity = night ? 0.5 : dusk ? 1.2 : 1.9;
      sun.color.set(dusk && !night ? '#ffd2a0' : '#fff6e8');
      hemi.color.set(night ? '#ffd9b0' : '#fffaf0'); // 夜は暖かい間接照明の色
      scene.background.set(day ? '#dfe6ef' : night ? '#0a1224' : '#0f1a30');
      const has = (st.newspaper || {}).date === t.ymd && t.min >= 8 * 60 + 1;
      if (has !== boardHasToday) { boardHasToday = has; boardTex.redraw(); }
      if (t.mi !== clockMin) { clockMin = t.mi; clockT = t; clockTex.redraw(); }
      setTrophies(st.trophies || 0);
      setPending(W.pendingCount());
      xmas.visible = W.decorOf(t) === 'xmas';
    }
    // ケーキ（記念日・お祝いのとき）
    cake.visible = now < W.effects.cakeUntil || (st.events || []).some(e => e.type === 'milestone' && e.at && W.jstOf(Date.parse(e.at)).ymd === t.ymd);
    // 画面とランプ
    W.CAST.forEach(c => {
      const d = desks[c.id], a = W.byId[c.id];
      if (!d) return;
      const on = a && a.visible && !W.isNightEmpty(t);
      d.screenMat.emissive.set(on ? '#7fd4c1' : '#000000'); d.screenMat.color.set(on ? '#7fd4c1' : '#3b4a6b');
      if (d.lamp) {
        const lit = a.visible && (st.status.claude_working || W.isNight(t));
        d.lamp.intensity = lit ? 6 : 0;
        d.shade.material.color.set(lit ? '#ffd36b' : '#8a8a8a');
        d.shade.material.emissive.set(lit ? '#ffb83a' : '#000000');
      }
    });
  }

  /* ---------- 毎フレーム：2Dの人の状態を3Dの形に写す ---------- */
  const lerpAngle = (a, b, k) => { let d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * k; };
  function poseActors(now, dt) {
    for (const A of actors) {
      const { a, m, holder } = A;
      const vis = a.visible && a.alpha > 0.02;
      holder.visible = vis; A.blob.visible = vis;
      if (!vis) continue;
      const moving = a.path.length > 0;
      const seated = W.isSeated(a);
      const nap = a.pose === 'nap' && !moving;
      const sofa = a.pose === 'sofa' && !moving; // 休憩室のソファに座る（前＝右を向く）
      // 向き
      let face;
      if (moving) { const tg = a.path[0]; face = Math.atan2(tg[0] - a.x, tg[1] - a.y); }
      else if (seated) face = 0;
      else if (sofa) face = Math.PI / 2;
      else if (a.key === 'meet') face = Math.atan2(W.MEET_C[0] - a.x, W.MEET_C[1] - a.y);
      else if (a.key === 'news-board' || a.key === 'archive') face = Math.PI;
      else face = Math.atan2(camera.position.x - a.x, camera.position.z - a.y);
      if (Math.hypot(a.x - (A.lastX ?? a.x), a.y - (A.lastY ?? a.y)) > 3) A.face = face; // 急に場所が変わったとき（はじめ・入り直し）
      A.face = lerpAngle(A.face, face, Math.min(1, dt * 9));
      A.lastX = a.x; A.lastY = a.y;
      // 位置
      let x = a.x, y = 0, z = a.y;
      { // 席の近くでは、机の左右の真ん中へ寄せる（椅子と同じ位置に座るように）
        const [sx, sz] = W.seatOf(a.c), d = Math.hypot(a.x - sx, a.y - sz);
        const k = a.c.noDesk ? 0 : seated ? 1 : Math.max(0, 1 - d / 1.2);
        x += (a.c.desk[0] - sx) * k;
        if (!seated) z -= SEAT_BACK * k;
      }
      m.root.rotation.set(0, 0, 0); m.root.position.set(0, 0, 0);
      const ht = (now - a.hopStart) / 1000;
      const hop = ht >= 0 && ht < 1.35 && !W.reduceMotion ? Math.abs(Math.sin(ht / 0.45 * Math.PI)) * 0.42 : 0;
      const wt = (now - (a.wiggleStart || -1e9)) / 1000; // 席で小さく体を動かす
      const wig = wt >= 0 && wt < 0.5 && !W.reduceMotion ? Math.sin(wt / 0.5 * Math.PI) * 0.14 : 0;
      const swing = moving && !W.reduceMotion ? Math.sin(a.walkPhase) * 0.6 : 0;
      let legX = swing, armX = 0, armZ = 0.08, bob = 0;
      if (nap) {
        holder.rotation.y = 0;
        m.root.rotation.x = -Math.PI / 2;
        x = 0.8; y = SOFA_SEAT - A.minZ * 0.8; z = W.NAP[1] + 1.0; // minZ は大きさを掛けたあとの値
        legX = 0; armZ = 0.15;
      } else {
        holder.rotation.y = A.face;
        if (seated) { z -= SEAT_BACK; y = SEAT_H + 0.02 - A.hipY; legX = -1.45; armX = -0.95; }
        if (sofa) { y = SOFA_SEAT + 0.04 - A.hipY; legX = -1.45; armX = -0.35; }
        if (moving) bob = Math.abs(Math.sin(a.walkPhase)) * 0.05;
        else if (!W.reduceMotion) bob = (Math.sin(now / 560 + A.ph) + 1) * 0.008;
        if (seated && !W.reduceMotion && Math.sin(now / 2300 + A.ph) > 0.25) armX += Math.sin(now / 75 + A.ph) * 0.08; // ときどきタイピング
      }
      holder.position.set(x, y + hop + wig, z);
      m.bodyG.position.y = bob;
      if (m.legL) m.legL.rotation.x = seated ? legX : legX;
      if (m.legR) m.legR.rotation.x = seated ? legX : -legX;
      if (m.armL) m.armL.rotation.set(armX - swing * 0.8, 0, -armZ);
      if (m.armR) m.armR.rotation.set(armX + swing * 0.8, 0, armZ);
      if (m.head) m.head.rotation.set(0, 0, 0);
      if (m.tail) m.tail.rotation.y = Math.sin(now / 1000 * (moving ? 9 : 3)) * 0.35;
      // 薄くなる（玄関の出入り）
      const al = Math.max(0, Math.min(1, a.alpha));
      A.own.transparent = al < 0.999; A.own.opacity = al; A.own.depthWrite = al > 0.5;
      // 影
      A.blob.visible = !seated && !nap && !sofa;
      A.blob.position.set(x, 0.012, z); A.blob.material.opacity = 0.16 * al;
      // 持ち物
      for (const [k, o] of Object.entries(A.carry)) o.visible = a.carry === k && al > 0.5;
    }
  }

  /* ---------- 名札・吹き出し・札（DOMを頭の上に置く） ---------- */
  const tmp = new THREE.Vector3();
  function toScreen(v, w, h) { tmp.copy(v).project(camera); return { x: (tmp.x + 1) / 2 * w, y: (1 - tmp.y) / 2 * h, ok: tmp.z < 1 && tmp.z > -1 }; }
  const GAP = 3;
  function updateLabels(now, t) {
    const w = host.clientWidth, h = host.clientHeight;
    // スマホなど狭い画面：名札は名前だけ（状態は点の色）にして小さくする。吹き出しも小さめ
    const compact = w < 600;
    if (labels.classList.contains('compact') !== compact) { labels.classList.toggle('compact', compact); actors.forEach(A => { A.tagKey = ''; }); }
    const items = [];
    for (const A of actors) {
      const { a } = A;
      const vis = A.holder.visible && a.alpha > 0.3;
      // 退社・外出で姿がないときも、2Dと同じように、ふだんの居場所の上に「不在」などの名札を出す（2Dと3Dで在席の見え方をそろえる）
      if (vis) { A.head.getWorldPosition(tmp); tmp.y += 0.12; }
      else { const hp = W.homeOf(a.c); tmp.set(hp[0], 1.55, hp[1]); }
      const p = toScreen(tmp, w, h);
      if (!p.ok) { A.tag.style.display = 'none'; A.bubble.classList.remove('show'); continue; }
      A.tag.classList.toggle('gone', !vis);
      if (!vis) A.bubble.classList.remove('show');
      A.tag.style.display = '';
      const work = a.c.id === 'rascalulu' && W.museWork ? W.museWork() : '';
      const st = W.presenceOf ? W.presenceOf(a) : { k: 'in', label: a.c.role };
      const sub = work || (st.k === 'in' ? (a.c.role || '在席') : st.label);
      const key = `${a.c.name}|${sub}|${st.k}`;
      if (A.tagKey !== key) { // 名前（点つき）と、その下の役割・状態
        A.tagKey = key; A.tag.textContent = '';
        const n = document.createElement('span'); n.className = 'o3-name'; n.textContent = a.c.name;
        const d = document.createElement('i'); d.className = 'o3-dot ' + st.k; n.prepend(d);
        A.tag.append(n); // キャラの上は名前だけ（v11）。役割・状態は下のメンバー一覧に書く
        void sub;
      }
      A.tag.classList.toggle('work', !!work);
      A.tag.title = `${a.c.name}｜${a.c.role}`;
      A.tag.style.opacity = !vis ? '0.7' : W.isSeated(a) ? '1' : '0.85';
      // 吹き出しも名札とひとかたまりにして並べる（名札とセリフ、セリフどうしが重ならないように）
      const napping = a.pose === 'nap' && !a.path.length;
      const text = !vis ? '' : a.bubble && now <= a.bubble.until ? a.bubble.text : napping ? 'Z'.repeat(1 + Math.floor((now / 600) % 3)) : '';
      if (A.bubble.textContent !== text) A.bubble.textContent = text;
      A.bubble.classList.toggle('show', !!text);
      A.bubble.classList.toggle('zzz', !!text && napping && !(a.bubble && now <= a.bubble.until));
      const tw = A.tag.offsetWidth, th = A.tag.offsetHeight;
      const bw = text ? A.bubble.offsetWidth : 0, bh = text ? A.bubble.offsetHeight + 4 : 0;
      items.push({ A, x: p.x, y0: p.y, y: p.y, w: Math.max(tw, bw), h: th + bh, th, tw, text });
    }
    const badgeAt = [];
    // 机のタスクの数（期限切れがあれば赤）
    W.CAST.forEach(c => {
      const b = badges[c.id];
      const tk = window.officeTasks && window.officeTasks.deskBadge ? window.officeTasks.deskBadge(c.id) : null;
      if (!tk || !tk.open) { b.style.display = 'none'; return; }
      const p = toScreen(tmp.set(c.desk[0], DESK_H * 0.5, c.desk[1] + DESK_D / 2), w, h);
      if (!p.ok) { b.style.display = 'none'; return; }
      b.style.display = ''; b.textContent = `タスク ${tk.open > 99 ? '99+' : tk.open}`; b.title = `担当のタスク 残り${tk.open}件`;
      b.classList.toggle('late', !!tk.late);
      b.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
      badgeAt.push({ x: p.x, y: p.y + 9, w: 50, h: 18, fixed: true }); // 名札をかぶせない
    });
    // 手前（画面の下）から置き、重なった名札は上へずらす
    items.sort((p, q) => q.y0 - p.y0 || p.x - q.x);
    const placed = [];
    // 画面の上に乗っているボタン（1日デモ・正面に戻す・速さ・2D/3D）と承認待ちの札にも、名札をかぶせない
    const hr = host.getBoundingClientRect();
    document.querySelectorAll('#demoBtn, #demoCap, #o3home, #speedSw, .view-wrap .viewswitch').forEach(e => {
      if (e.hidden || !e.offsetWidth) return; const r = e.getBoundingClientRect();
      if (r.bottom < hr.top || r.top > hr.bottom) return;
      placed.push({ x: r.left - hr.left + r.width / 2, y: r.bottom - hr.top, w: r.width, h: r.height, fixed: true });
    });
    if (pendEl && pendEl.style.display !== 'none' && pendEl.offsetWidth) {
      const r = pendEl.getBoundingClientRect(); placed.push({ x: r.left - hr.left + r.width / 2, y: r.bottom - hr.top, w: r.width, h: r.height, fixed: true });
    }
    placed.push(...badgeAt);
    const hitAt = (it, x, y) => placed.find(o => Math.abs(o.x - x) < (o.w + it.w) / 2 + GAP && y > o.y - o.h - GAP && y - it.h < o.y + GAP);
    const TOP = compact ? 4 : 48; // 画面の上の端（速さ・2D/3D のボタンの段）より上には出さない。狭い画面はボタンそのものを避けるので、ボタンのすき間も使う
    const place = it => {
      // まず上へ1〜2段ずらす。それでも重なる・上にはみ出すときは、左右へずらす（大勢が集まったときに名札が縦に長く積み上がらないように）
      let y = it.y0, ok = false;
      for (let n = 0; n < 3; n++) {
        const hit = hitAt(it, it.x, y);
        if (!hit) { ok = y - it.h >= TOP; break; }
        y = hit.y - hit.h - GAP;
      }
      if (ok) { it.y = y; return true; }
      const half = it.w / 2 + 2;
      for (const yy of [it.y0, it.y0 - it.h - GAP]) {
        if (yy - it.h < TOP && yy !== it.y0) continue;
        for (let k = 1; k <= 8; k++) for (const sgn of [1, -1]) {
          const x = Math.max(half, Math.min(w - half, it.x + sgn * k * (it.w * 0.5 + GAP)));
          if (!hitAt(it, x, yy)) { it.x = x; it.y = yy; return true; }
        }
      }
      it.y = Math.max(it.h + TOP, y); return false;
    };
    items.forEach(it => {
      const x0 = it.x;
      // 狭い画面で吹き出しの置き場がないときは、吹き出しを出さずに名札だけにする（セリフはAIチャットに出る）
      let ok = place(it);
      if (!ok && compact && it.text) { it.text = ''; it.A.bubble.classList.remove('show'); it.h = it.th; it.w = it.tw; it.x = x0; ok = place(it); }
      // それでも置き場がない名札は、狭い画面ではその間だけ隠す（重ねて読めなくするより、すっきり見せる）
      it.A.tag.classList.toggle('squeezed', !ok && compact);
      if (ok || !compact) placed.push(it);
    });
    items.forEach(({ A, x, y, y0, th, text }) => {
      A.tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      A.tag.style.setProperty('--lift', `${Math.max(0, y0 - y).toFixed(1)}px`);
      if (text) {
        const bx = Math.max(A.bubble.offsetWidth / 2 + 4, Math.min(w - A.bubble.offsetWidth / 2 - 4, x));
        A.bubble.style.transform = `translate(${bx.toFixed(1)}px, ${(y - th - 4).toFixed(1)}px) translate(-50%, -100%)`;
      }
    });
    // 出来事の札（投稿完了・伸びた など）
    const live = new Set();
    for (const s of W.effects.signs) {
      const k = (now - s.t0) / s.ms; if (k >= 1) continue;
      live.add(s);
      let el = signEls.get(s);
      if (!el) { el = document.createElement('div'); el.className = 'o3-sign'; el.textContent = s.text; el.style.background = s.color; labels.appendChild(el); signEls.set(s, el); }
      const p = toScreen(tmp.set(s.pos[0], 2.7, s.pos[1]), w, h);
      const rise = W.reduceMotion ? 0 : Math.min(1, k * 4) * 14;
      el.style.opacity = k > 0.8 ? String((1 - k) / 0.2) : '1';
      el.style.display = p.ok ? '' : 'none';
      el.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y - rise).toFixed(1)}px) translate(-50%, -100%)`;
    }
    for (const [s, el] of signEls) if (!live.has(s)) { el.remove(); signEls.delete(s); }
    // 承認待ちの棚の件数の札（2Dと同じ「承認待ち N件」）
    if (!pendEl) { pendEl = document.createElement('div'); pendEl.className = 'o3-sign o3-pend'; labels.appendChild(pendEl); }
    const ptx = `承認待ち ${W.pendingCount()}件`; if (pendEl.textContent !== ptx) pendEl.textContent = ptx;
    { const p = toScreen(tmp.set(pbx + pbw / 2 - 0.2, PB_H + 0.15, pbz + pbd / 2 + 0.4), w, h); pendEl.style.display = p.ok ? '' : 'none'; pendEl.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%)`; }
    // なでたときのハート：頭の上から、ゆらゆら浮かんで消える（3Dの空間の中を上がる）
    const hl = new Set();
    for (const hz of (W.effects.hearts || [])) {
      const age = (now - hz.t0) / 1000; if (age < 0 || age > 1.8) continue;
      const A = actors.find(x => x.a.c.id === hz.id); if (!A || !A.holder.visible) continue;
      hl.add(hz);
      let el = heartEls.get(hz);
      if (!el) { el = document.createElement('div'); el.className = 'o3-heart'; el.textContent = hz.icon || '♥'; labels.appendChild(el); heartEls.set(hz, el); }
      A.head.getWorldPosition(tmp);
      tmp.x += hz.dx + Math.sin(age * 4 + hz.ph) * 0.18; tmp.z += hz.dz; tmp.y += 0.3 + age * 0.9;
      const p = toScreen(tmp, w, h);
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${0.7 + Math.min(1, age * 3) * 0.5})`;
      el.style.opacity = String(Math.max(0, 1 - Math.max(0, age - 1) / 0.8));
    }
    for (const [hz, el] of heartEls) if (!hl.has(hz)) { el.remove(); heartEls.delete(hz); }
  }
  const heartEls = new Map();

  /* ---------- さわる：体を押すと説明カード、ダブルクリック（ダブルタップ）でなでる ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function actorAt(ev) {
    const r = canvas.getBoundingClientRect();
    ndc.set((ev.clientX - r.left) / r.width * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(actors.filter(A => A.holder.visible).map(A => A.holder), true);
    for (const hit of hits) { let o = hit.object; while (o && !o.userData.actorId) o = o.parent; if (o) return o.userData.actorId; }
    return null;
  }
  let downAt = null, lastTap = { id: null, t: 0 }, hoverRaf = 0;
  canvas.addEventListener('pointerdown', ev => { downAt = { x: ev.clientX, y: ev.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', ev => {
    if (!downAt) return;
    const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y), quick = performance.now() - downAt.t < 500;
    downAt = null;
    if (moved > 6 || !quick) return; // ドラッグ（回す・動かす）のときは何もしない
    const id = actorAt(ev); if (!id) return;
    const now = performance.now();
    if (lastTap.id === id && now - lastTap.t < 380) { kit.pet && kit.pet(id); lastTap = { id: null, t: 0 }; return; }
    lastTap = { id, t: now };
    kit.openCard && kit.openCard(id);
  });
  canvas.addEventListener('pointermove', ev => {
    if (ev.pointerType === 'touch' || ev.buttons || hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; canvas.style.cursor = actorAt(ev) ? 'pointer' : ''; });
  });

  /* ---------- 追いかける：カメラがキャラのあとをついて回る（回す・拡大はそのままできる） ---------- */
  const chip = document.createElement('div'); chip.className = 'o3-follow'; chip.hidden = true;
  const chipText = document.createElement('span'); const chipStop = document.createElement('button');
  chipStop.type = 'button'; chipStop.textContent = 'やめる'; chipStop.setAttribute('aria-label', '追いかけるのをやめる');
  chip.append(chipText, chipStop); host.appendChild(chip);
  let follow = null; // { id, since, goneSince }
  function startFollow(id) {
    const A = actors.find(x => x.a.c.id === id); if (!A) return;
    follow = { id, since: performance.now(), goneSince: 0 };
    chipText.textContent = `👀 ${A.a.c.name}を追いかけ中`; chip.hidden = false;
  }
  function stopFollow() { follow = null; chip.hidden = true; }
  chipStop.addEventListener('click', stopFollow);
  const fv = new THREE.Vector3(), fd = new THREE.Vector3();
  function followStep(now, dt) {
    if (!follow) return;
    const A = actors.find(x => x.a.c.id === follow.id);
    if (!A) { stopFollow(); return; }
    if (!A.holder.visible) { // 退社して見えなくなったら、少し待ってやめる
      follow.goneSince = follow.goneSince || now;
      if (now - follow.goneSince > 2500) { stopFollow(); kit.toast && kit.toast(`${A.a.c.name}は退社しました。追いかけを終えます`); }
      return;
    }
    follow.goneSince = 0;
    fv.copy(A.holder.position); fv.y = 0.9;
    fd.copy(fv).sub(controls.target).multiplyScalar(Math.min(1, dt * 4));
    controls.target.add(fd); camera.position.add(fd);
    if (now - follow.since < 1400) { // 始めの少しだけ、近くへ寄る
      const dist = camera.position.distanceTo(controls.target), want = 14;
      if (dist > want) { fd.copy(camera.position).sub(controls.target).setLength(dist + (want - dist) * Math.min(1, dt * 3)); camera.position.copy(controls.target).add(fd); }
    }
  }

  /* ---------- 大きさ ---------- */
  let firstSize = true;
  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    if (firstSize) { firstSize = false; home(); }
  }
  const ro = new ResizeObserver(resize); ro.observe(host);

  /* ---------- 動かす ---------- */
  let running = false, last = performance.now(), raf = 0;
  function loop(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const t = W.time();
    updateWorld(t, now);
    poseActors(now, dt);
    followStep(now, dt);
    controls.update();
    renderer.render(scene, camera);
    updateLabels(now, t);
    raf = requestAnimationFrame(loop);
  }
  return {
    show() { if (running) return; running = true; resize(); last = performance.now(); raf = requestAnimationFrame(loop); },
    hide() { running = false; cancelAnimationFrame(raf); },
    home() { stopFollow(); home(); },
    follow: startFollow, unfollow: stopFollow, following: () => (follow ? follow.id : null),
    debug: { scene, camera, controls, actors },
  };
}
