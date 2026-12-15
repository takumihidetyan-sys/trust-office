/* みんなのオフィス — 眺めて楽しむオフィス（静的ページ）
 * - 斜め上から見下ろすアイソメトリック描画（canvas）
 * - 1日のタイムテーブル（日本時間）で7人が動く
 * - state.json を60秒ごとに読み直し、新しいイベントIDで動きを再生
 * デバッグ用: ?time=08:00 / ?date=2026-12-25 / ?speed=30 / ?replay=1 / ?local=1
 */
(() => {
'use strict';

const CFG = Object.assign({ owner: '', repo: '', branch: 'main', path: 'site/state.json', pollMs: 60000 }, window.OFFICE_CONFIG || {});
const qs = new URLSearchParams(location.search);
const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- 時刻（日本時間） ---------- */
const JST = 9 * 3600e3;
const SPEED = Math.min(600, Math.max(1, Number(qs.get('speed')) || 1));
const baseReal = Date.now();
let baseVirt = Date.now();
(() => {
  const t = qs.get('time'), d = qs.get('date');
  if (!t && !d) return;
  const n = new Date(Date.now() + JST);
  let y = n.getUTCFullYear(), mo = n.getUTCMonth(), day = n.getUTCDate(), h = n.getUTCHours(), mi = n.getUTCMinutes();
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) { [y, mo, day] = d.split('-').map(Number); mo -= 1; }
  if (t && /^\d{1,2}:\d{2}$/.test(t)) { [h, mi] = t.split(':').map(Number); }
  baseVirt = Date.UTC(y, mo, day, h, mi) - JST;
})();
// 1日デモの間は、デモの時計（場面の時刻から、ふつうの速さで進む）を使う
let demoClock = null, demoSince = 0;
// キャラの動きの速さ（ボタンは 1.0／1.5／2.0）。歩く速さ・出来事の間合い・吹き出しの長さに効く。時計の進み方は変えない。端末に保存
// ボタンの 1.0 は、もとの動き（2026-12-14 より前）の2倍の速さ。1.5 は3倍、2.0 は4倍
const PACES = [1, 1.5, 2], PACE_BASE = 2;
let paceSel = (() => { try { const v = Number(localStorage.getItem('office-pace-v2')); return PACES.includes(v) ? v : 1; } catch (e) { return 1; } })();
let PACE = paceSel * PACE_BASE;
const realNowMs = () => baseVirt + (Date.now() - baseReal) * SPEED;
const nowMs = () => (demoClock != null ? demoClock + (Date.now() - demoSince) : realNowMs());
const WD = ['日', '月', '火', '水', '木', '金', '土'];
function jst(ms) {
  const d = new Date(ms + JST);
  const y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1, day = d.getUTCDate();
  const h = d.getUTCHours(), mi = d.getUTCMinutes(), s = d.getUTCSeconds();
  return { y, mo, d: day, h, mi, s, wd: d.getUTCDay(), min: h * 60 + mi + s / 60,
    ymd: `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}` };
}
const hm = (h, m) => h * 60 + m;
const parseHM = s => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '')); return m ? hm(+m[1], +m[2]) : null; };
const pad2 = n => String(n).padStart(2, '0');

/* ---------- 座標（アイソメトリック） ---------- */
// 2026-12-13：部屋を 20×16 → 25×20 マスに広げた（家具と人の大きさはそのまま、間をあけた）
const GX = 30, GY = 24, HW = 24, HH = 12, WALL = 96;
const SW = (GX + GY) * HW + 40, SH = WALL + 28 + (GX + GY) * HH + 28;
const X0 = GY * HW + 20, Y0 = WALL + 28;
const SPR = 1.2; // スプライトの表示倍率（論理px）
const iso = (gx, gy) => ({ x: X0 + (gx - gy) * HW, y: Y0 + (gx + gy) * HH });

/* ---------- キャスト ---------- */
const CAST = [
  { id: 'rascalulu', name: 'ラスカるる', role: '朝刊・連絡', desk: [16.5, 13], arrive: hm(7, 30), color: '#e8873a' },
  { id: 'minitaku', name: 'ミニたく', role: 'AI・DX推進', desk: [9.2, 12.2], arrive: hm(7, 55), color: '#2f5fa8' },
  { id: 'chibishiba', name: 'ちびしば', role: '代表', desk: [14.9, 6.5], arrive: hm(7, 57), color: '#3a3a3a' },
  { id: 'claude', name: 'Claude', role: '開発', desk: [10.8, 18.7], arrive: hm(7, 0), color: '#d97a3a' },
  { id: 'obsidian', name: 'Obsidianくん', role: '資料・保管', desk: [27.05, 4.6], noDesk: true, arrive: hm(7, 10), color: '#7550c8' }, // 机はなし（保管庫の書類棚がObsidianくんの場所。desk は棚の位置）
  { id: 'chappy', name: 'チャッピー', role: '相談役', desk: [18.1, 21.1], arrive: hm(7, 20), color: '#555' },
  { id: 'gemini', name: 'ジェミたん', role: '調査役', desk: [23.8, 15.5], arrive: hm(7, 25), color: '#6a6ee8' },
];
const BY = Object.fromEntries(CAST.map(c => [c.id, c]));
const DESK_CAST = CAST.filter(c => !c.noDesk); // 机のあるキャラ
// 人間のキャラ（なでるはしない。差し入れはする）
const HUMANS = new Set(['minitaku', 'chibishiba']);
const canPet = id => !HUMANS.has(id);
const ALIAS = { ruru: 'rascalulu', lulu: 'rascalulu', taku: 'minitaku', shiba: 'chibishiba', clawd: 'claude', chatgpt: 'chappy', antigravity: 'gemini' };
// 設定画面（Supabase）から来るもの：チャットのアイコン、ルーティン
const ICONS = {};
let routinesOverride = null;
// ルーティン名の（）書きは出さない（2026-12-15 たくみ「見たらわかることは（）で書かなくていい」）。例：朝刊（AIニュースまとめ）→ 朝刊
const plainName = s => { const x = String(s || '').replace(/\s*[（(][^）)]*[）)]/g, '').trim(); return x || String(s || ''); };
const plainRoutines = R => R && { daily: (R.daily || []).map(r => ({ ...r, text: plainName(r.text) })), weekly: (R.weekly || []).map(r => ({ ...r, text: plainName(r.text) })), monthly: (R.monthly || []).map(r => ({ ...r, text: plainName(r.text) })) };
const castOf = who => BY[who] || BY[ALIAS[String(who || '').toLowerCase()]] || null;

const seatOf = c => [c.desk[0] - 0.72, c.desk[1] - 0.72];
const exitOf = c => { const s = seatOf(c); return [s[0] + 1.15, s[1] - 1.15]; };
// だれかの所へ行くときに立つ場所（Obsidianくんは机がないので、保管庫の書類棚の前）
const visitSpot = c => (c.id === 'obsidian' ? ARCHIVE_VISIT : exitOf(c));
const DOOR_IN = [28.7, 21.1], DOOR_OUT = [30.9, 21.1];
const BOARD_SPOT = [10.4, 1.25];
const ARCHIVE_SPOT = [26.6, 2.3];
const ARCHIVE_VISIT = [26.6, 6.0]; // Obsidianくんに用事があるときに立つ場所（保管庫の書類棚の前）
const COPIER = [26.0, 9.0];       // コピー機（左奥の角）
// 会議室：画面に対して横長のテーブルを置き、奥の列3人・手前の列4人で並ぶ。
// (s, d) は「奥行き（gx+gy）」と「左右（gx-gy）」。左右を3以上ずらして顔が重ならないようにする
const sd = (s, d) => [(s + d) / 2, (s - d) / 2];
const MEET_S = 8.4;               // テーブル中央の奥行き
const MEET_C = sd(MEET_S, 0);
const MEET_SPOTS = {
  minitaku: sd(5.6, -4.1), chibishiba: sd(5.6, 0), rascalulu: sd(5.6, 4.1),
  claude: sd(11.3, -6), chappy: sd(11.3, -2), obsidian: sd(11.3, 2), gemini: sd(11.3, 6),
};
const meetSpot = c => MEET_SPOTS[c.id] || MEET_C;
const WINDOWS = [['R', 0.7, 6.6], ['R', 13.6, 6.4], ['L', 8.6, 9.0]]; // 窓（壁・始まり・長さ）。v6 で大きくした。部屋を広げたとき（2026-12-14）に奥の壁の窓を1つ足した
// 観葉植物の場所（2D・3D 共通）
const PLANTS = [[29.4, 10.5], [7.4, 0.5], [0.5, 17.4], [23.2, 0.5], [12.6, 23.4], [0.5, 8.2]];
const WIN_TOP = -92, WIN_H = 74;                      // 窓の上の端と高さ（壁の上での位置）
const BREAK = [[2.2, 19.4], [2.2, 20.9], [2.2, 22.4]];
const NAP = [1.15, 21.0];         // ソファの真ん中から手前に横になる（奥の2席は座れるように空ける）
// 休憩室のソファに座る場所（奥から手前へ。v10：休憩室では立ったままにせず、ソファに座る）
const SOFA_SPOTS = [[0.78, 19.25], [0.78, 20.2], [0.78, 21.15], [0.78, 22.2]];
// 承認待ちの棚（資料室・保管室の左の壁ぎわ）。依頼書は承認されるまでここに置く
const PENDING_BOX = [24.0, 2.7, 0.7, 1.3];   // x, y, 幅, 奥行き（Obsidianくんの名札と重ならない、手前寄り）
const SHELF_SPOT = [25.2, 3.35];  // 棚の前（Obsidianくんが置く・取り出す場所）
const COUNTER_IN = [26.6, 3.75];  // 書類棚の内側（Obsidianくんが受け取る・渡す場所。外側は ARCHIVE_VISIT）

/* ---------- 画像 ---------- */
const sprites = {};
for (const c of CAST) { const im = new Image(); im.src = `assets/sprites/${c.id}.png`; sprites[c.id] = im; }

/* ---------- 状態 ---------- */
const DEFAULT_LINES = {
  morning: ['朝刊、今日も未来が来てるよ', '刷りたての未来、貼っといたよ'],
  post: ['届け、タイムラインの向こうへ', '投稿完了。あとは反応待ち'],
  idle: ['いい流れ、来てる', 'ひと息ついたら、もうひと押し', 'ふむ、悪くない'],
  lunch: ['いただきます。午後の燃料補給', 'お昼は大事な作業です'],
  snack: ['あまいものタイム、開店です', '糖分は思考の味方'],
  meeting: ['会議は短く、手は早く', '今日の作戦を確認しよう'],
  night: ['あと1行だけ…のつもり', '夜は静かで、はかどる'],
};
// キャラごとの言い回し（個性が出るように）。state.json の lines と合わせて、ランダムに選ぶ
const CHAR_LINES = {
  rascalulu: {
    morning: ['朝刊、今日も未来が来てるよ', '刷りたての未来、持ってきたよ', 'ニュースはあったかいうちにどうぞ', '世界はひと晩でまた進んだみたい', '今日のAIニュース、届いたよ', '一面から読むのがおすすめ', 'きのうの続きが、もう載ってる'],
    idle: ['お知らせ係、いつでも出動できるよ', '連絡、ぜんぶ拾っておいたよ', 'しっぽで風向きを読んでます', '次の作業の時刻、ちゃんと覚えてる', '受付、異常なし', 'みんなの予定、見張っておくね', '届いたものは、すぐ仕分けるよ', 'ルーティン表、きょうも順調'],
    night: ['おやすみ前に、明日の朝刊が楽しみ', 'ソファが呼んでる…', '戸締まり確認、よし', '明日の段取り、メモしておいた'],
  },
  minitaku: {
    post: ['よし、投稿ボタンは任せて', 'この1枚で決めにいく', 'タイミングは今。押した！', '届け、タイムラインの向こうへ', '文字の大きさ、最後に直した', '表紙で止まってもらえたら勝ち'],
    idle: ['次の投稿、もう頭の中にある', '写真、あと1枚だけ選ばせて', '反応、こっそり見に行こう', '見出し、3案出してみた', 'この話題、{chappy}に相談しようかな', '数字は{gemini}に確かめてもらおう', '朝刊からネタ、拾っておいた', '保存されやすい形にしてみる'],
    lunch: ['いただきます。ネタはごはんの後で', 'お昼は迷わない。いつものやつ', '食べながら考えるのは禁止'],
  },
  chibishiba: {
    meeting: ['会議は短く、手は早く', 'よし、今日の作戦を決めよう', '結論から聞こう', '今日いちばん大事なのはどれだ', '担当と締め切りを決めて終わろう'],
    idle: ['いい仕事だ。次も頼む', 'その調子。数字はあとからついてくる', 'よし、任せた', '迷ったら小さく出してみよう', 'チームの連携、いい感じだ', '困ったら早めに言ってくれ', '今日の山場は午後だな'],
    lunch: ['腹が減っては判断ができぬ', '昼はしっかり食べる。代表命令だ', '休むのも仕事のうちだ'],
  },
  claude: {
    idle: ['依頼書、受け取った。静かに燃えてる', 'コードは書いた。あとはテストが語る', 'バグは見つけた順に退治する', '設計図、頭の中でもう3回組んだ', '画面で確かめてから出すね', '小さく直して、すぐ確かめる', '手順書どおりに、一歩ずつ', '分からない所は「未確認」と書く'],
    night: ['夜のコードは、よく冴える', 'あと1行だけ…本当に1行だけ', '静かな夜は、はかどる', '明日の朝までに仕上げておく'],
  },
  obsidian: {
    idle: ['完了書、棚の特等席にしまった', '記録は未来の自分への手紙', '索引までつけておいたよ', '資料室は今日も整列中', 'リンク、ちゃんとつないだよ', '古いメモも、探せばすぐ出る', 'レポートは完了書の隣に置いた'],
  },
  chappy: {
    snack: ['あまいものタイム、開店です', '糖分は思考の味方。どうぞ', '反対意見はおやつのあとで', '休憩も作戦のうち'],
    idle: ['反対意見も用意してあるよ', '別の角度から見てみよう', '迷ったら、まず小さく試そう', '答えはひとつじゃないからね', '読む人の気持ちで見直そう', 'その案、3行で言える？', '弱点から先に考えよう'],
  },
  gemini: {
    idle: ['調査完了。星3つ分の発見', '裏取りまで済ませたよ', '比べてみたら、面白い差が出た', '虫眼鏡、今日も絶好調', '出どころが2つ以上あると安心', '数字は日付といっしょに確かめる', '資料室に新しい棚ができてた'],
  },
};
// 同じ出来事にはいつも同じ文を選ぶ（チャット欄を描き直しても文が変わらないように）
function pickBy(seed, arr) { let h = 0; for (const ch of String(seed)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return arr[h % arr.length]; }
let state = { newspaper: { date: '', headlines: [] }, newspaper_archive: [], events: [], chat: [], status: {}, tasks: [], posts: [], routines: { daily: [], weekly: [], monthly: [] }, lines: {}, weather: {}, trophies: 0 };
let stateLoaded = false;
const localChat = [];

/* ---------- 動くもの ---------- */
const actors = CAST.map(c => ({
  c, x: 0, y: 0, path: [], alpha: 1, visible: true, face: 1, walkPhase: 0,
  hopStart: -1e9, bubble: null, busy: false, key: null, pose: 'sit', leaving: false,
}));
const A = Object.fromEntries(actors.map(a => [a.c.id, a]));
const effects = { confetti: [], signs: [], hearts: [], cakeUntil: 0, pendMinus: 0, pendPlus: 0 };
// 承認待ちの棚の件数：未着手の依頼書の数。受け渡しの途中は、手に持っている分を足し引きする（デモは本物を変えずに数だけ動かす）
function pendingCount() {
  const base = (state.status && state.status.moc_pending) || 0;
  if (performance.now() - (effects.pendT || 0) > 120000) { effects.pendMinus = 0; effects.pendPlus = 0; } // 受け渡しが途中で止まっても、2分たてば本当の数に戻す
  return Math.max(0, base + (demo ? demo.pend || 0 : 0) - effects.pendMinus + effects.pendPlus);
}
// ソファの空いている席（だれかが座っている・向かっている・寝ている席はよける）
function freeSofa(me) {
  const taken = s => actors.some(o => o !== me && o.visible && (o.sofaAt === s || dist([o.x, o.y], s) < 0.55 || (o.path.length && dist(o.path[o.path.length - 1], s) < 0.3) || (o.pose === 'nap' && s[1] > NAP[1] - 0.7 && dist([o.x, o.y], NAP) < 1.5)));
  return SOFA_SPOTS.find(s => !taken(s)) || null;
}
// 用事の途中で、空いていればソファに座ってひと息（休憩室で立ったままにしない）
async function sofaBreak(a, ms) {
  const s = freeSofa(a); if (!s) return;
  a.sofaAt = s;
  try {
    await walkTo(a, s);
    if (a.muteUntil && performance.now() < a.muteUntil) return;
    a.pose = 'sofa'; await wait(ms);
  } finally { a.sofaAt = null; if (a.pose === 'sofa' && !a.borrowed) a.pose = 'sit'; }
}

/* ---------- Muse（るる）の作業 → ラスカるるの動き ---------- */
// ラスカるる＝Muse（るる）。ルーティン欄の「るるの定期作業」の時刻になると、ラスカるるがその作業をしに行く
// どこで作業するかは、作業名の言葉で決める（上から順に見る）
const MUSE_PLACES = [
  { re: /朝刊|ニュース/, place: 'news', min: 3, icon: '📰' },
  { re: /メール|配達|DM|連絡|お知らせ/, place: 'door', min: 5, icon: '✉️' },
  { re: /MOC|整理|バックアップ|棚卸|ダイジェスト|保管|記録|アーカイブ/, place: 'archive', min: 8, icon: '🗂️' },
  { re: /投稿|カルーセル|ランキング|リール/, place: 'minitaku', min: 6, icon: '📣' },
  { re: /使用量|チェック/, place: 'desk', min: 2, icon: '📊' },
  { re: /フォロー|巡回|Threads|Instagram|下書き|ネタ/, place: 'desk', min: 10, icon: '📱' },
  { re: /./, place: 'desk', min: 8, icon: '💻' },
];
const museKind = text => MUSE_PLACES.find(k => k.re.test(text || '')) || MUSE_PLACES[MUSE_PLACES.length - 1];
let museManual = null; // できごと.md の「作業」で始めた作業 { text, ymd, start }
// いま Muse がしている作業（なければ null）。{ text, kind, start, end }
function museWorkNow(t) {
  const R = routinesOverride || state.routines || {};
  const m = t.min, list = [];
  (R.daily || []).forEach(r => list.push(r));
  (R.weekly || []).filter(r => String(r.weekday || '').startsWith(WD[t.wd])).forEach(r => list.push(r));
  (R.monthly || []).filter(r => r.day === t.d).forEach(r => list.push(r));
  let best = null;
  for (const r of list) {
    const k = museKind(r.text);
    let start = r.every === 'hour' ? Math.floor(m / 60) * 60 : parseHM(r.time);
    if (start == null) continue;
    const end = start + k.min;
    if (m < start || m >= end) continue;
    const hourly = r.every === 'hour';
    if (!best || (best.hourly && !hourly) || (best.hourly === hourly && start > best.start)) best = { text: r.text, kind: k, start, end, hourly };
  }
  // できごと.md の「作業」（記録から探すので、ページを開き直しても続きが出る）
  const manual = [];
  if (museManual) manual.push(museManual);
  (state.events || []).filter(e => e.type === 'work' && e.at).forEach(e => { const ms = Date.parse(e.at); if (!isNaN(ms)) { const j = jst(ms); manual.push({ text: e.label || '作業', ymd: j.ymd, start: j.min }); } });
  // v13：「作業完了」「作業失敗」の記録があとにある作業は、もう作業中ではない
  const ended = (state.events || []).filter(e => (e.type === 'work_done' || e.type === 'work_fail') && e.at).map(e => { const j = jst(Date.parse(e.at)); return { text: e.label || '', ymd: j.ymd, m: j.min }; });
  for (const w of manual) {
    if (w.ymd !== t.ymd) continue;
    if (ended.some(x => x.ymd === w.ymd && x.m >= w.start && (x.text === w.text || sameTask(x.text, w.text)))) continue;
    const k = museKind(w.text);
    if (m >= w.start && m < w.start + k.min && (!best || best.hourly || w.start >= best.start)) best = { text: w.text, kind: k, start: w.start, end: w.start + k.min, hourly: false };
  }
  return best;
}
// 作業の場所に合わせた、ラスカるるの行き先
function museTarget(c, w, m) {
  const sit = { key: 'muse-desk', pos: seatOf(c), visible: true, pose: 'sit' };
  switch (w.kind.place) {
    case 'news': return m - w.start < 1 ? { key: 'news-door', pos: DOOR_IN, visible: true, pose: 'stand' } : { key: 'news-hand', pos: exitOf(BY.minitaku), visible: true, pose: 'stand' };
    case 'door': return { key: 'muse-door', pos: DOOR_IN, visible: true, pose: 'stand' };
    case 'archive': return { key: 'muse-archive', pos: [ARCHIVE_SPOT[0] - 1.0, ARCHIVE_SPOT[1] + 0.5], visible: true, pose: 'stand' };
    case 'minitaku': return m - w.start < 2 ? sit : { key: 'muse-post', pos: exitOf(BY.minitaku), visible: true, pose: 'stand' };
    default: return sit;
  }
}
// 名札に出す作業名：かっこの中を外し、長いときは最初の区切りまで（「…」で途中を切らない）
const short12 = s => { let x = String(s).replace(/（[^）]*）|\([^)]*\)/g, '').trim(); if (x.length > 14) x = x.split(/[\s→・]/)[0]; return x.length > 14 ? x.slice(0, 14) : x; };
const short16 = s => (s.length > 16 ? s.slice(0, 16) + '…' : s);

/* ---------- 1日のタイムテーブル ---------- */
function forgotDay(t) { return t.d % 3 === 0; }
// 夜の常駐（2026-12-15 たくみ）：ミニたく・ちびしば以外は、夜もオフィスにいる（デモのときは今までどおり出社・退社を見せる）
const RESIDENTS = ['claude', 'rascalulu', 'obsidian', 'chappy', 'gemini'];
const SLEEP_FROM = hm(22, 0), SLEEP_TO = hm(6, 30);
const inSleepTime = m => m >= SLEEP_FROM || m < SLEEP_TO;
// その夜にソファで寝る1人：夜ごとに常駐の5人からランダム（日付で決めるので、読み直しても同じ人）
function sleeperOf(t) {
  const d = new Date(Date.UTC(t.y, t.mo - 1, t.d - (t.min < hm(12, 0) ? 1 : 0)));
  const key = d.toISOString().slice(0, 10);
  let h = 2166136261; for (const ch of key) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return RESIDENTS[(h >>> 0) % RESIDENTS.length];
}
function desired(c, t, real = t) {
  const m = t.min;
  const away = { key: 'away', pos: DOOR_OUT, visible: false, pose: 'stand' };
  const home = { key: 'seat', pos: seatOf(c), visible: true, pose: 'sit' };
  let present;
  switch (c.id) {
    case 'minitaku': present = m >= c.arrive && m < hm(22, 0); break;
    case 'chibishiba': present = m >= c.arrive && m < hm(22, 2); break;
    case 'claude': present = !demo || m >= c.arrive || m < hm(1, 0); break;
    case 'rascalulu': present = !demo || m >= c.arrive || m < hm(1, 0); break;
    case 'obsidian': present = true; break; // 資料室・保管室に常駐（v8）
    case 'chappy': present = !demo || (m >= c.arrive && m < hm(22, 5)); break;
    case 'gemini': present = !demo || (m >= c.arrive && m < hm(22, 8)); break;
    default: present = true;
  }
  if (!present) return away;
  // Muse（るる）の作業中は、ラスカるるがその作業をする（会議・昼寝より先）
  if (c.id === 'rascalulu') { const w = museWorkNow(real); if (w) return museTarget(c, w, real.min); }
  // 季節・曜日のイベント（クリスマス会・週末の乾杯など）の時間は、みんなで集まる
  const sp = specialOf(t);
  if (sp && sp.where && m >= sp.start && m < sp.end) return { key: 'party-' + sp.id, pos: partySpot(c, sp), visible: true, pose: sp.where === 'break' && PARTY_SOFA[c.id] ? 'sofa' : 'stand' };
  // 夜（22:00〜6:30）は、その夜の1人が休憩室のソファで寝る
  if (!demo && inSleepTime(m) && sleeperOf(t) === c.id) return { key: 'nap', pos: NAP, visible: true, pose: 'nap' };
  // 10:00 会議
  if (m >= hm(10, 0) && m < hm(10, 15)) return { key: 'meet', pos: meetSpot(c), visible: true, pose: 'stand' };
  // 8:00 朝刊（ラスカるるが玄関へ → 掲示板へ）
  if (c.id === 'rascalulu') {
    if (m >= hm(8, 0) && m < hm(8, 1)) return { key: 'news-door', pos: DOOR_IN, visible: true, pose: 'stand' };
    if (m >= hm(8, 1) && m < hm(8, 3)) return { key: 'news-hand', pos: exitOf(BY.minitaku), visible: true, pose: 'stand' };
  }
  if (c.id === 'minitaku' && m >= hm(8, 2) && m < hm(8, 4)) return { key: 'news-board', pos: BOARD_SPOT, visible: true, pose: 'stand' };
  // 12:00 昼休み
  if (m >= hm(12, 0) && m < hm(13, 0)) {
    if (c.id === 'rascalulu') return { key: 'nap', pos: NAP, visible: true, pose: 'nap' };
    if (c.id === 'minitaku' && m < hm(12, 40)) return { key: 'lunch', pos: SOFA_SPOTS[0], visible: true, pose: 'sofa' };
    if (c.id === 'chibishiba' && m < hm(12, 40)) return { key: 'lunch', pos: SOFA_SPOTS[1], visible: true, pose: 'sofa' };
  }
  // 15:00 おやつ（チャッピーが配って回る）
  if (c.id === 'chappy' && m >= hm(15, 0) && m < hm(15, 7)) {
    const order = ['minitaku', 'chibishiba', 'claude', 'rascalulu', 'obsidian', 'gemini', 'chappy'];
    const i = Math.floor(m - hm(15, 0));
    const who = BY[order[i]];
    return { key: 'snack' + i, pos: who.id === 'chappy' ? seatOf(c) : visitSpot(who), visible: true, pose: 'stand' };
  }
  // Obsidianくんは資料室・保管室が居場所（用事のときだけ出てきて、終わったら戻る）
  if (c.id === 'obsidian') return { key: 'archive', pos: ARCHIVE_SPOT, visible: true, pose: 'stand' };
  // 22:00 夜：デモのときだけ、今までどおりラスカるるが休憩室で寝る
  if (demo && c.id === 'rascalulu' && (m >= hm(22, 0) || m < hm(1, 0))) return { key: 'nap', pos: NAP, visible: true, pose: 'nap' };
  return home;
}

function phaseOf(t) {
  const m = t.min;
  if (m < hm(7, 0) || m >= hm(25, 0)) return m < hm(1, 0) ? '夜ふかしタイム' : '深夜（静かに常駐中）';
  if (m < hm(8, 0)) return '出社タイム';
  if (m < hm(8, 5)) return '朝刊タイム';
  if (m < hm(10, 0)) return 'お仕事中';
  if (m < hm(10, 15)) return '会議中';
  if (m < hm(12, 0)) return 'お仕事中';
  if (m < hm(13, 0)) return '昼休み';
  if (m >= hm(15, 0) && m < hm(15, 10)) return 'おやつタイム';
  if (m < hm(18, 0)) return 'お仕事中';
  if (m < hm(18, 15)) return '片付け';
  if (m < hm(22, 0)) return '夕方のお仕事';
  return '夜の時間';
}
// 朝モード／夜モード：ふだんは時刻で自動。デモ用に手動でも切り替えられる（見た目だけ。みんなの予定は時刻どおり）
let lightMode = (() => { try { return localStorage.getItem('office-light') || 'auto'; } catch (e) { return 'auto'; } })();
const rawNight = t => t.min >= hm(22, 0) || t.min < hm(6, 30);
const rawDusk = t => t.min >= hm(17, 0) && t.min < hm(18, 30);
const isNight = t => lightMode === 'night' || (lightMode === 'auto' && rawNight(t));
const isDusk = t => lightMode === 'auto' && rawDusk(t);
const hhmm = m => `${pad2(Math.floor(m / 60))}:${pad2(Math.floor(m) % 60)}`; // 一覧用（08:00 の形）
const fmtHM = m => `${Math.floor(m / 60)}:${String(Math.floor(m) % 60).padStart(2, '0')}`;
// 自動の切り替え時刻（v8 依頼書の例「次は7:00に朝」「次は18:30に夜」どおり。7:00 は出社タイムの始まり）
const DAY_START = hm(7, 0), NIGHT_START = hm(18, 30);
const isDarkAuto = t => t.min >= NIGHT_START || t.min < DAY_START;
// 窓の外が暗いか（夜の表示か）
const isDark = t => lightMode === 'night' || (lightMode === 'auto' && isDarkAuto(t));
// 自動のとき、次に朝／夜へ切り替わる時刻
const nextAutoSwitch = t => (isDarkAuto(t) ? { at: fmtHM(DAY_START), to: '朝' } : { at: fmtHM(NIGHT_START), to: '夜' });
// 場面の時刻：手動の朝・夜で、本当の時刻がその場面に合わないときは、朝は 9:30、夜は 23:00 から時間が進む
//   （朝は 8:05〜18:00、夜は 22:30〜7:00 の中をくり返す。切り替えた時刻から、本当の時計と同じ速さで進む）
// 時計・ルーティン・朝刊など「本当の時刻」で決まるものは、そのまま本当の時刻を使う
const withMin = (t, m) => Object.assign({}, t, { min: m, h: Math.floor(m / 60), mi: Math.floor(m % 60) });
const SCENE_WIN = { day: { a: hm(8, 5), b: hm(18, 0), start: hm(9, 30) }, night: { a: hm(22, 30), b: hm(7, 0), start: hm(23, 0) } };
const inWin = (w, m) => (w.a < w.b ? m >= w.a && m < w.b : m >= w.a || m < w.b);
let manualClock = null; // { mode, at }：場面の時計が動き始めた時刻
function sceneT(t) {
  if (lightMode === 'auto') return t;
  const w = SCENE_WIN[lightMode];
  if (!manualClock || manualClock.mode !== lightMode) {
    if (inWin(w, t.min)) return t; // 本当の時刻が合っているあいだは、本当の時刻
    manualClock = { mode: lightMode, at: nowMs() };
  }
  const len = (w.b - w.a + 1440) % 1440;
  const el = Math.max(0, (nowMs() - manualClock.at) / 60000);
  const off = ((w.start - w.a + 1440) % 1440 + el) % len;
  return withMin(t, (w.a + off) % 1440);
}
function seasonOf(t) { const m = t.mo; return m >= 3 && m <= 5 ? 'spring' : m >= 6 && m <= 8 ? 'summer' : m >= 9 && m <= 11 ? 'autumn' : 'winter'; }
function decorOf(t) {
  const { mo, d } = t;
  if (mo === 12 && d <= 25) return 'xmas';
  if ((mo === 12 && d >= 29) || (mo === 1 && d <= 7)) return 'newyear';
  if (mo === 10 && d >= 20) return 'halloween';
  if (mo === 7 && d <= 7) return 'tanabata';
  return '';
}
function greetingOf(t) {
  const h = t.h;
  if (h >= 4 && h < 7) return isDark(t) ? '早起きですね' : 'おはようございます'; // 夜明け前（夜の表示）は「おはよう」にしない
  if (h >= 7 && h < 10) return 'おはようございます';
  if (h >= 10 && h < 17) return 'こんにちは';
  if (h >= 17 && h < 22) return 'おつかれさまです';
  if (h >= 22 || h < 4) return '夜おそくまでおつかれさまです';
  return 'おつかれさまです';
}
const WEATHER_JA = { sunny: '晴れ', clear: '晴れ', cloudy: 'くもり', rain: '雨', rainy: '雨', snow: '雪', snowy: '雪' };
const weatherKey = () => { const c = String((state.weather || {}).condition || '').toLowerCase(); return c === 'clear' ? 'sunny' : c === 'rainy' ? 'rain' : c === 'snowy' ? 'snow' : c; };

/* ---------- 歩く ---------- */
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const SIT_SINK = 12; // 席に座っているときは体を少し下げ、机と椅子に収まって見えるようにする
const isSeated = a => a.visible && !a.path.length && a.pose === 'sit' && dist([a.x, a.y], seatOf(a.c)) < 0.15;
// ふだんの居場所（Obsidianくんは保管室、ほかは自分の席）
const homeOf = c => (c.id === 'obsidian' ? ARCHIVE_SPOT : seatOf(c));
const atHome = a => (a.c.id === 'obsidian' ? a.visible && !a.path.length && dist([a.x, a.y], ARCHIVE_SPOT) < 0.2 : isSeated(a));
/* ---------- 机・家具をよけて歩く（細かいマス目で道を探す） ---------- */
const NAV = 0.25, NAV_M = 0.32;                      // マスの細かさ・体の半径ぶんの余白
const NAV_W = Math.ceil((GX + 1.6) / NAV), NAV_H = Math.ceil(GY / NAV);
let OBST = [];                                       // 通れない四角 [x0, y0, x1, y1]（余白こみ）
function buildObstacles() {
  const L = [], r = (x0, y0, x1, y1) => L.push([x0 - NAV_M, y0 - NAV_M, x1 + NAV_M, y1 + NAV_M]);
  DESK_CAST.forEach(c => { const boss = c.id === 'chibishiba', w = boss ? 2.2 : 1.8, d = boss ? 1.4 : 1.25; r(c.desk[0] - w / 2, c.desk[1] - d / 2, c.desk[0] + w / 2, c.desk[1] + d / 2); });
  r(0.1, 18.75, 0.95, 22.95);   // ソファ
  r(3.75, 20.4, 4.45, 21.3);    // ローテーブル
  r(3.9, 18.5, 4.45, 19.05);    // ウォーターサーバー
  r(25.25, 4.25, 28.85, 4.95);  // 保管庫の書類棚
  r(PENDING_BOX[0], PENDING_BOX[1], PENDING_BOX[0] + PENDING_BOX[2], PENDING_BOX[1] + PENDING_BOX[3]); // 承認待ちの棚
  r(COPIER[0] - 0.4, COPIER[1] - 0.4, COPIER[0] + 0.4, COPIER[1] + 0.4); // コピー機
  PLANTS.forEach(([x, y]) => r(x - 0.22, y - 0.22, x + 0.22, y + 0.22));
  OBST = L;
}
const MEET_SD = [MEET_C[0] + MEET_C[1], MEET_C[0] - MEET_C[1]];
function blockedAt(x, y) {
  const inDoor = x > GX - 1.6 && y > 20.25 && y < 21.95; // 玄関の出入り口
  if (x < 0.35 || y < 0.35 || y > GY - 0.35 || x > (inDoor ? GX + 1.5 : GX - 0.35)) return true;
  // 会議テーブル（斜めに置いた長いテーブル）
  if (Math.abs(x + y - MEET_SD[0]) < 1.3 + 0.45 && Math.abs(x - y - MEET_SD[1]) < 4.9 + 0.45) return true;
  for (const o of OBST) if (x > o[0] && x < o[2] && y > o[1] && y < o[3]) return true;
  return false;
}
let NAV_GRID = null;
function navGrid() {
  if (NAV_GRID) return NAV_GRID;
  buildObstacles();
  NAV_GRID = new Uint8Array(NAV_W * NAV_H);
  for (let j = 0; j < NAV_H; j++) for (let i = 0; i < NAV_W; i++) NAV_GRID[j * NAV_W + i] = blockedAt((i + 0.5) * NAV, (j + 0.5) * NAV) ? 1 : 0;
  return NAV_GRID;
}
const cellOf = p => [Math.max(0, Math.min(NAV_W - 1, Math.floor(p[0] / NAV))), Math.max(0, Math.min(NAV_H - 1, Math.floor(p[1] / NAV)))];
const cellPt = (i, j) => [(i + 0.5) * NAV, (j + 0.5) * NAV];
function lineFree(p, q) {
  const n = Math.ceil(dist(p, q) / 0.08);
  for (let k = 0; k <= n; k++) { const t = n ? k / n : 0; if (blockedAt(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t)) return false; }
  return true;
}
// いちばん近い通れるマス（机に寄った場所から歩き出すとき・机の前で止まるとき）
function nearestFree(p) {
  const g = navGrid(), [ci, cj] = cellOf(p);
  if (!g[cj * NAV_W + ci]) return [ci, cj];
  for (let r = 1; r < 16; r++) {
    let best = null, bd = 1e9;
    for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      if (i < 0 || j < 0 || i >= NAV_W || j >= NAV_H || g[j * NAV_W + i]) continue;
      if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== r) continue;
      const d = dist(cellPt(i, j), p); if (d < bd) { bd = d; best = [i, j]; }
    }
    if (best) return best;
  }
  return [ci, cj];
}
// p から q への道（曲がり角の点の並び。最後は q）
function findPath(p, q) {
  navGrid(); // 机の四角を先に用意する
  if (lineFree(p, q)) return [q.slice()];
  const g = navGrid(), [si, sj] = nearestFree(p), [gi, gj] = nearestFree(q);
  const N = NAV_W * NAV_H, start = sj * NAV_W + si, goal = gj * NAV_W + gi;
  const gs = new Float32Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const heap = []; const push = (f, k) => { heap.push([f, k]); let i = heap.length - 1; while (i) { const u = (i - 1) >> 1; if (heap[u][0] <= heap[i][0]) break; [heap[u], heap[i]] = [heap[i], heap[u]]; i = u; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const h = k => { const dx = Math.abs(k % NAV_W - gi), dy = Math.abs(((k / NAV_W) | 0) - gj); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy); };
  gs[start] = 0; push(h(start), start);
  let found = false;
  while (heap.length) {
    const [, k] = pop();
    if (done[k]) continue; done[k] = 1;
    if (k === goal) { found = true; break; }
    const i = k % NAV_W, j = (k / NAV_W) | 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const ni = i + di, nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= NAV_W || nj >= NAV_H) continue;
      const nk = nj * NAV_W + ni;
      if (g[nk] || done[nk]) continue;
      if (di && dj && (g[j * NAV_W + ni] || g[nj * NAV_W + i])) continue; // 角をかすめない
      const ng = gs[k] + (di && dj ? 1.414 : 1);
      if (ng < gs[nk]) { gs[nk] = ng; from[nk] = k; push(ng + h(nk), nk); }
    }
  }
  if (!found) return [q.slice()];
  const cells = [];
  for (let k = goal; k !== -1; k = from[k]) cells.push(cellPt(k % NAV_W, (k / NAV_W) | 0));
  cells.reverse();
  // 見通せるところは、まっすぐ歩く（曲がり角だけ残す）
  const out = [];
  let cur = p, idx = 0;
  if (!lineFree(p, cells[0])) { out.push(cells[0]); cur = cells[0]; }
  while (idx < cells.length) {
    if (lineFree(cur, q)) break;
    let far = idx;
    for (let k = cells.length - 1; k > idx; k--) if (lineFree(cur, cells[k])) { far = k; break; }
    out.push(cells[far]); cur = cells[far]; idx = far + 1;
  }
  out.push(q.slice());
  return out;
}
function routeTo(a, target, { visible = true } = {}) {
  const pts = [];
  const here = [a.x, a.y];
  const fromSeat = !a.c.noDesk; // 席にいるかは場所で決める（行き先の key は先に変わっていることがある）
  a.arriving = !a.visible && visible; // 玄関から入ってきて席へ向かう間は「出社中」
  if (!a.visible) { // 玄関から入ってくる
    a.x = DOOR_OUT[0]; a.y = DOOR_OUT[1]; a.alpha = 0; a.visible = true;
    pts.push(DOOR_IN.slice());
  } else if (fromSeat && dist(here, seatOf(a.c)) < 0.3) {
    pts.push(exitOf(a.c));
  }
  const toSeat = dist(target, seatOf(a.c)) < 0.05;
  if (!visible) { pts.push(DOOR_IN.slice(), DOOR_OUT.slice()); a.leaving = true; }
  else {
    if (toSeat) pts.push(exitOf(a.c));
    pts.push(target.slice());
    a.leaving = false;
  }
  // 点と点のあいだは、机や家具をよけた道にする（席に出入りする一歩はそのまま）
  const out = [];
  let cur = [a.x, a.y];
  for (const q of pts) {
    // 自分の席と、席を立った一歩先のあいだだけは、まっすぐ（椅子を引いて立つ動き）
    const s0 = seatOf(a.c), e0 = exitOf(a.c), seatStep = !a.c.noDesk && ((dist(cur, s0) < 0.3 && dist(q, e0) < 0.05) || (dist(cur, e0) < 0.3 && dist(q, s0) < 0.05));
    if (seatStep) out.push(q); else out.push(...findPath(cur, q));
    cur = q;
  }
  a.path = out;
}
// 着いたら次へ進む約束を果たす。行き先を変えたとき・デモを止めたときも果たして、待っている出来事が止まったままにならないようにする
const arrive = a => { if (a && a.onArrive) { const f = a.onArrive; a.onArrive = null; f(); } };
function walkTo(a, target) {
  if (!a || (a.muteUntil && performance.now() < a.muteUntil)) return Promise.resolve(); // 打ち切られた出来事・用事の続き
  return new Promise(res => {
    arrive(a);
    routeTo(a, target);
    if (!a.path.length) { res(); return; } // もうそこにいる
    let done = false;
    const fin = () => { if (done) return; done = true; clearTimeout(tm); res(); };
    const tm = setTimeout(fin, 40000); // 念のため：40秒たっても着かなければ先へ進む
    a.onArrive = fin;
  });
}

/* ---------- 吹き出し・跳ねる ---------- */
function say(a, text, ms = 3400, chat = true) {
  ms /= Math.min(PACE, 2.5); // 吹き出しは読める長さを残す
  if (!a || !text) return;
  if (a.muteUntil && performance.now() < a.muteUntil) return; // 打ち切られた出来事・用事の続きは話さない
  // オフィスの中の会話は、AIチャットにも出す（ひとりごと・なでたときの反応は出さない）
  if (chat !== false && !/^Z+$/.test(text) && performance.now() > chatQuietUntil) addLocalChat(a.c.id, text, typeof chat === 'string' ? chat : undefined, true);
  // 近くにいる人の吹き出しは消す（会話の吹き出しが重ならないように）
  actors.forEach(o => { if (o !== a && o.bubble && Math.hypot(o.x - a.x, o.y - a.y) < 2.8) o.bubble = null; });
  a.bubble = { text: dispName(text).slice(0, 40), until: performance.now() + ms };
}
let evGen = 0; // 出来事・用事の世代。デモを止めると1つ進み、それまでの続きは打ち切る
let chatQuietUntil = 0; // この時刻までは、オフィスの会話をAIチャットに出さない（手動の切り替え直後）
function hop(a) { if (a) a.hopStart = performance.now(); }
const wait = ms => new Promise(r => setTimeout(r, ms / PACE));
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const hush = a => { if (a) a.bubble = null; };
const hold = (a, item) => { if (a && !(a.muteUntil && performance.now() < a.muteUntil)) a.carry = item; }; // 手に持つもの：paper / letter / doc / cake / cup / null
// 机や場所の上に、少しのあいだ札を出す（投稿完了・伸びた など）
function popSign(pos, text, color = '#2fb36b', ms = 3200) { effects.signs.push({ pos, text, color, t0: performance.now(), ms }); }
function flashCard(id) { const el = $(id) && $(id).closest('.card'); if (!el) return; const pane = el.closest('.win-pane'); if (pane && pane.hidden) { const b = $('tab-' + pane.dataset.k); if (b) b.classList.add('ping'); return; } if (reduceMotion) return; el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
const CAKE_SPOT = sd(MEET_S + 2.0, 1.0);   // 会議テーブルの手前（ケーキを置きに行く場所）
// インスタの3アカウント（v11）。担当キャラが投稿ボタンを押し、伸びた・節目を知らせる
// トラスト（合同会社トラスト）は @trust.7700（2026-12-15 代表が確定）
const ACCTS = [
  { k: 'meguru', name: 'meguru', handle: '@meguru.app', owner: 'minitaku' },
  { k: 'chibitaku', name: 'ちびたく', handle: '@chibitaku.lab', owner: 'rascalulu' },
  { k: 'trust', name: 'トラスト', handle: '@trust.7700', owner: 'chibishiba' },
];
const acctOf = k => ACCTS.find(a => a.k === k) || null;
const lastPick = new WeakMap(); // 同じ一覧から続けて同じ文を選ばない
const pick = arr => {
  if (arr.length < 2) return arr[0];
  let i = Math.floor(Math.random() * arr.length);
  if (i === lastPick.get(arr)) i = (i + 1 + Math.floor(Math.random() * (arr.length - 1))) % arr.length;
  lastPick.set(arr, i); return arr[i];
};
function linesFor(kind, who) {
  const own = (CHAR_LINES[who] || {})[kind] || [];
  const fromState = state.lines && Array.isArray(state.lines[kind]) ? state.lines[kind].filter(s => typeof s === 'string' && s.trim()) : [];
  const base = fromState.length ? fromState : DEFAULT_LINES[kind] || DEFAULT_LINES.idle;
  // キャラの言い回しを多めに混ぜる（state.json の文も、ときどき出る）
  return own.length ? [...own, ...own, ...base] : base;
}

/* ---------- イベント（state.json） ---------- */
const queue = [];
let playing = false;
function enqueue(e) { queue.push(e); if (!playing) runQueue(); }
async function runQueue() {
  playing = true;
  while (queue.length) {
    const e = queue.shift();
    flowPulse(e.type);
    // 1つの出来事が止まっても、あとの出来事（とデモ）が待ちっぱなしにならないよう、90秒で次へ進む
    try { await Promise.race([playEvent(e), new Promise(r => setTimeout(r, 90000))]); } catch (err) { console.warn(err); }
  }
  playing = false;
}
const present = id => A[id] && A[id].visible && A[id].alpha > 0.5 && !A[id].leaving;
async function borrow(ids, fn) {
  const as = ids.map(id => A[id]).filter(a => a && a.visible && !a.leaving);
  const g = evGen;
  as.forEach(a => { a.busy = true; a.borrowed = true; a.errand = false; a.gen = g; a.muteUntil = 0; });
  try { await fn(); } finally { as.forEach(a => { if (a.gen !== g) return; a.busy = false; a.borrowed = false; a.key = null; a.gen = null; }); }
}

/* ---------- 席を離れて戻る（生活ループ）：ときどき1人が用事に出て、席へ戻る ---------- */
const WATER_SPOT = [4.7, 19.3];
const ERRANDS = [
  { who: 'rascalulu', run: async a => {           // 玄関へ（ドアで消えて、戻るときに現れる）
    say(a, pick(['ちょっと玄関見てくるね', 'お知らせ、来てないか見てくる']), 3400, false);
    await walkTo(a, DOOR_IN); await walkTo(a, DOOR_OUT);
    await wait(3500);
    await walkTo(a, DOOR_IN); say(a, pick(['ただいま', '異常なし！']), 3400, false); await wait(700);
  } },
  { who: 'obsidian', run: async a => {            // 保管室の棚を整理
    say(a, pick(['棚を整理しよう', 'あの記録、たしか3段目']), 3400, false);
    await walkTo(a, [ARCHIVE_SPOT[0] + 1.2, ARCHIVE_SPOT[1] + 0.6]); await wait(1500); hold(a, 'doc'); say(a, pick(['あった', '索引どおり、ここにあった']), 3400, false); await wait(700);
  } },
  { who: 'minitaku', run: async a => {            // チャッピーの席へ相談
    await walkTo(a, exitOf(BY.chappy)); say(a, pick(['ちょっと相談いい？', 'この案、どう見える？']), 3400, 'chappy'); await wait(1600);
    if (present('chappy')) { say(A.chappy, pick(['いいよ。反対意見も用意してある', '聞かせて。別の角度から見よう']), 3400, 'minitaku'); await wait(2200); }
    say(a, pick(['ありがとう！', 'よし、決めた']), 3400, 'chappy'); await wait(900);
  } },
  { who: 'claude', run: async a => {              // 休憩室で水を飲む
    say(a, pick(['お水休憩。冷却も大事', 'ちょっと頭を冷やしてくる']), 3400, false); await walkTo(a, WATER_SPOT); await wait(1600); hold(a, 'cup'); await sofaBreak(a, 4200);
  } },
  { who: 'gemini', run: async a => {              // 資料室で調べもの
    say(a, pick(['資料を探そう', '虫眼鏡の出番だね']), 3400, false); await walkTo(a, [ARCHIVE_SPOT[0] + 1.3, ARCHIVE_SPOT[1] + 0.3]); await wait(1800); hold(a, 'doc'); await wait(500);
  } },
  { who: 'chappy', run: async a => {              // 掲示板を見に行く
    await walkTo(a, BOARD_SPOT); say(a, pick(['掲示板チェック', '今日の朝刊、別の読み方もできるね']), 3400, false); await wait(2600);
  } },
  // ↓ 相手の机へ行って手渡す・話す（連携しているところを見せる）
  { who: 'obsidian', run: async a => visit(a, 'claude', 'doc',
    ['参考資料、持ってきたよ', '前回の記録、ここに置くね'], ['助かる。すぐ読む', 'ありがとう、設計に使う']) },
  { who: 'gemini', run: async a => visit(a, 'minitaku', 'doc',
    ['調べた数字、渡しとくね', '比較表、できたよ'], ['心強い！', 'これで判断できる']) },
  { who: 'claude', run: async a => visit(a, 'obsidian', 'doc',
    ['{obsidian}、このメモ保管お願い', '作業メモ、棚に入れてもらえる？'], ['了解、索引つけてしまう', '特等席にしまっとく']) },
  { who: 'chappy', run: async a => visit(a, 'chibishiba', 'doc',
    ['別の案もまとめました', '反対意見、1枚にしてきた'], ['聞こう。短くな', 'いい視点だ']) },
  { who: 'minitaku', run: async a => visit(a, 'gemini', null,
    ['この話題、裏取りできる？', '数字、もう一回確かめたい'], ['任せて。虫眼鏡よし', '30分で返すね']) },
  { who: 'rascalulu', run: async a => visit(a, 'minitaku', 'letter',
    ['連絡、まとめて届けに来たよ', 'お知らせ、ここに置くね'], ['ありがとう、見ておく', '了解、すぐ目を通す']) },
  { who: 'chibishiba', run: async a => visit(a, 'minitaku', null,
    ['今日の投稿、どうだ？', '次の一手は決まったか？'], ['いい流れです', 'このあと出します']) },
  { who: 'chibishiba', run: async a => {          // みんなの様子を見に
    await walkTo(a, exitOf(BY.claude)); say(a, pick(['{claude}、調子どう？', '進みはどうだ？']), 3400, 'claude'); await wait(1500);
    if (present('claude')) { say(A.claude, pick(['順調。静かに燃えてる', 'あと少しで山頂です']), 3400, 'chibishiba'); await wait(1800); }
  } },
  // ↓ 2026-12-14 に足した用事（オフィスをにぎやかに）
  { who: 'chappy', run: async a => {              // コーヒーを入れに
    say(a, pick(['コーヒー入れてこよう', 'ひと息いれよう']), 3400, false); await walkTo(a, WATER_SPOT); await wait(2200); hold(a, 'cup'); await sofaBreak(a, 3800);
  } },
  { who: 'minitaku', run: async a => {            // コピーを取りに
    say(a, pick(['資料、刷ってくる', 'コピー取ってくるね']), 3400, false); await walkTo(a, COPY_SPOT); await wait(2400); hold(a, 'doc'); say(a, pick(['よし、刷れた', 'あったかい紙']), 3400, false); await wait(500);
  } },
  { who: 'gemini', run: async a => {              // 窓の外を眺める
    await walkTo(a, LOOK_SPOTS[0]); say(a, pick(['空の色、きれい', '雲の形、何かに見える']), 3400, false); await wait(3000);
  } },
  { who: 'chibishiba', run: async a => {          // 見回り（2人の席に寄る）
    const ids = ['claude', 'chappy', 'gemini', 'minitaku', 'rascalulu'].filter(present).sort(() => Math.random() - 0.5).slice(0, 2);
    for (const id of ids) {
      await walkTo(a, exitOf(BY[id])); say(a, pick(['どうだ、進んでるか', '困りごとはないか', 'いい顔してるな']), 3400, id); await wait(1500);
      if (present(id) && !A[id].path.length) { say(A[id], pick(['はい、順調です', 'もう少しで形になります', 'ばっちりです']), 3400, 'chibishiba'); hop(A[id]); await wait(1600); }
    }
  } },
  { who: 'rascalulu', run: async a => {           // 窓の外を眺める
    await walkTo(a, LOOK_SPOTS[1]); say(a, pick(['未来、ちょっと見えた気がする', 'しっぽで風を感じる']), 3400, false); await wait(3000);
  } },
  { who: 'chappy', run: async a => {              // 植物に水やり
    hold(a, 'cup'); say(a, pick(['植物に水をあげよう', '緑も仲間だからね']), 3400, false);
    await walkTo(a, PLANT_SPOTS[Math.floor(Math.random() * PLANT_SPOTS.length)]); await wait(2200); hold(a, null); say(a, pick(['ぐんぐん育て', 'よし、元気']), 3400, false); await wait(600);
  } },
  { who: 'claude', run: async a => {              // ストレッチ
    await walkTo(a, STRETCH_SPOT); say(a, pick(['のびー。背中がほぐれる', '体も再起動']), 3400, false); hop(a); await wait(1200); hop(a); await wait(1400);
  } },
  { who: 'minitaku', run: async a => {            // ストレッチ
    await walkTo(a, STRETCH_SPOT); say(a, pick(['肩、ぐるぐる', '目を休めよう']), 3400, false); hop(a); await wait(2200);
  } },
  { who: 'obsidian', run: async a => copyRun(a) },
  { who: 'obsidian', run: async a => visit(a, 'gemini', 'doc',
    ['この記録、調べものに使えるかも', '似た話、前にもあったよ'], ['ありがたい！', '過去の記録は宝だね']) },
  { who: 'obsidian', run: async a => visit(a, 'minitaku', 'doc',
    ['先週の投稿の記録、まとめたよ', '反応の良かった回、ここにある'], ['見る見る！', '次の参考にする']) },
  // ↓ 立ち話（2人が通路で落ち合って話す）
  { who: 'claude', run: async a => standTalk(a, 'gemini', [['a', 'さっきの調べもの、どうだった？'], ['b', '面白いのが見つかったよ'], ['a', 'あとで詳しく聞かせて']]) },
  { who: 'minitaku', run: async a => standTalk(a, 'chappy', [['a', '次の投稿、どっちの案がいい？'], ['b', '短いほう。反対意見もあるけどね'], ['a', 'なるほど、それでいこう']]) },
  { who: 'rascalulu', run: async a => standTalk(a, 'chibishiba', [['a', '今日の朝刊、読んだ？'], ['b', '読んだ。3本目がいい'], ['a', 'でしょ！']]) },
  { who: 'gemini', run: async a => standTalk(a, 'chappy', [['a', 'この数字、どう見る？'], ['b', '別の角度だと、こう見える'], ['a', 'たしかに！']]) },
  { who: 'chibishiba', run: async a => standTalk(a, 'claude', [['a', '例の件、方向は決まったか'], ['b', 'はい、2案にしぼりました'], ['a', 'よし、任せた']]) },
];
// 2026-12-14 に足した場所（どれも机・家具を避けた空いている所）
const COPY_SPOT = [25.2, 10.0];                    // コピー機の前
const LOOK_SPOTS = [[16.8, 1.25], [4.2, 1.25]];     // 奥の壁の窓の前
const PLANT_SPOTS = [[13.4, 22.5], [28.4, 10.9], [1.4, 8.6]];
const STRETCH_SPOT = [21.0, 18.2];
const TALK_SPOTS = [[12.8, 16.2], [20.6, 9.6], [7.0, 15.0], [21.8, 17.2]];
async function copyRun(a) {
  say(a, pick(['記録の控え、刷っておこう', 'コピー、取ってくる']), 3400, false); await walkTo(a, COPY_SPOT); await wait(2400); hold(a, 'doc'); await wait(500);
}
// 立ち話：相手が席にいれば、空いている通路で落ち合って話し、それぞれ席へ戻る
async function standTalk(a, bId, lines) {
  const b = A[bId];
  if (!b || !present(bId) || b.busy || !atHome(b) || !['seat', 'archive'].includes(b.key)) return;
  b.busy = true; b.errand = true;
  try {
    const sp = TALK_SPOTS[Math.floor(Math.random() * TALK_SPOTS.length)];
    await Promise.race([Promise.all([walkTo(a, sp), walkTo(b, [sp[0] + 1.0, sp[1] + 0.4])]), wait(20000)]);
    for (const [w, text] of lines) {
      if (b.borrowed || !present(bId)) break;
      const s = w === 'a' ? a : b; say(s, text, 3000, w === 'a' ? bId : a.c.id); if (w === 'b') hop(b); await wait(1800);
    }
    if (!b.borrowed) await Promise.race([walkTo(b, homeOf(b.c)), wait(20000)]);
  } finally {
    if (b.errand && !b.borrowed) { b.busy = false; b.errand = false; hold(b, null); }
  }
}
// 相手の机へ行き、持ち物を渡して、ひとことずつ話して戻る
async function visit(a, toId, item, lines, replies) {
  const b = A[toId];
  if (!b || !present(toId)) return;
  if (item) hold(a, item);
  await walkTo(a, visitSpot(b.c));
  if (item) hold(a, null);
  say(a, pick(lines), 3400, toId); await wait(1700);
  if (present(toId) && !b.path.length) { say(b, pick(replies), 3400, a.c.id); hop(b); await wait(1800); }
}
let errandIdx = 0, errandRunning = 0, nextErrandAt = performance.now() + 6000;
// 寝言（2026-12-15 たくみ「寝言を追加。ウィットなセリフで」）：ソファで寝ている人が、ときどきつぶやく。AIチャットにも「寝言」として出す
const SLEEP_TALK = {
  claude: ['…そのバグ…再現しました…むにゃ', '…コンテキスト…あふれる…あと少し…', '…テスト…全部…緑…', '…それ、仕様です…zzz'],
  rascalulu: ['…号外…号外…しっぽに大ニュース…', '…使用率…120%…ひぃ…', '…朝刊…もう刷っちゃった…', '…しっぽ…もう1本ほしい…'],
  obsidian: ['…索引…ア行から…順番に…', '…その記録…3段目の…左…', '…リンク切れ…許さない…', '…保管…完了…むにゃ'],
  chappy: ['…反対意見…もう1つだけ…', '…別の角度から見ると…枕…', '…その案…いいね…でも…', '…コーヒー…おかわり…'],
  gemini: ['…虫眼鏡…どこ置いたっけ…', '…裏取り…完了…むにゃ', '…その数字…出典は…夢…', '…比較表…あと1列…'],
  any: ['…デプロイは…明日…まとめて…', '…キャッシュ…消して…もう一回…', '…代表…それ…承認で…', '…Netlify…クレジット…節約…', '…ローカルでは…動いてた…'],
};
let nextSleepTalkAt = performance.now() + 20000;
function sleepTalk(now) {
  if (now < nextSleepTalkAt || demo) return;
  nextSleepTalkAt = now + 45000 + Math.random() * 45000;
  const a = actors.find(o => o.visible && o.alpha > 0.5 && o.pose === 'nap' && !o.path.length && !o.busy);
  if (!a) return;
  const own = SLEEP_TALK[a.c.id] || [];
  const text = pick(Math.random() < 0.65 && own.length ? own : SLEEP_TALK.any);
  say(a, text, 4600, false);
  if (performance.now() > chatQuietUntil) addLocalChat(a.c.id, `（寝言）${text}`, undefined, true);
}
// 席にいる人が、ときどき小さく体を動かす（5〜8秒に1人。吹き出し・チャットは出さない）
let nextWiggleAt = performance.now() + 3000;
function fidget(now) {
  if (now < nextWiggleAt) return;
  nextWiggleAt = now + 5000 + Math.random() * 3000;
  const seated = actors.filter(a => a.visible && !a.busy && !a.path.length && a.pose === 'sit' && a.alpha > 0.5);
  if (!seated.length) return;
  const a = seated[Math.floor(Math.random() * seated.length)];
  a.wiggleStart = now;
}
// 休憩室へ行く（2026-12-15 たくみ「休憩所へ行く頻度を上げて」）：水かコーヒーを取って、空いていればソファでひと息
const BREAK_LINES = {
  day: ['ひと息いれてくる', 'コーヒーの匂いにつられて', '休憩室でちょっと充電', '頭を冷やしてくる', 'おやつ残ってるかな'],
  night: ['夜のコーヒーは格別', '夜食タイム', 'ちょっと伸びてくる', '眠気覚ましに一杯'],
};
const breakRun = night => async a => {
  say(a, pick(night ? BREAK_LINES.night : BREAK_LINES.day), 3400, false);
  await walkTo(a, WATER_SPOT); await wait(1600); hold(a, 'cup'); await sofaBreak(a, 5200 + Math.random() * 3000);
};
function maybeErrand(now, t) {
  // 昼（7:00〜22:00）は今までどおり：2.5〜4.5秒ごと・同時に4人まで（いつも2〜3人が席を離れている）
  // 夜（22:00〜7:00、2026-12-15 たくみ）：用事を減らし、休憩室へ行く回数を増やす。6〜10秒ごと・同時に2人まで、半分ほどは休憩室へ（寝ている人は出ない）
  if (demo || playing || queue.length || now < nextErrandAt) return;
  const sm = sceneT(t).min, night = sm < hm(7, 0) || sm >= hm(22, 0);
  if (errandRunning >= (night ? 2 : 4)) return;
  nextErrandAt = now + (night ? 6000 + Math.random() * 4000 : 2500 + Math.random() * 2000);
  if (night && Math.random() < 0.5) {
    const ok = actors.filter(a => !a.busy && atHome(a) && ['seat', 'archive'].includes(desired(a.c, sceneT(t), t).key));
    if (ok.length) { runErrand(ok[Math.floor(Math.random() * ok.length)], { run: breakRun(true) }); return; }
  }
  for (let k = 0; k < ERRANDS.length; k++) {
    const e = ERRANDS[(errandIdx + k) % ERRANDS.length], a = A[e.who];
    if (!a || a.busy || !atHome(a) || !['seat', 'archive'].includes(desired(a.c, sceneT(t), t).key)) continue;
    errandIdx = (errandIdx + k + 1) % ERRANDS.length;
    runErrand(a, e);
    return;
  }
}
async function runErrand(a, e) {
  errandRunning++; a.busy = true; a.errand = true; const g = a.gen = evGen; a.muteUntil = 0;
  // 用事の途中で出来事に呼ばれたら、用事の続き（歩く・話す・持つ）は何もしない。続きが同じ人を動かすと、出来事の「着いたら次へ」を横取りして止めてしまうため
  const me = new Proxy(a, { get: (t, k) => (k === 'muteUntil' && (t.borrowed || !t.errand || t.gen !== g) ? Infinity : t[k]) });
  const job = (async () => { await e.run(me); await walkTo(me, homeOf(a.c)); hold(me, null); })();
  try { await Promise.race([job, wait(45000)]); } catch (err) { console.warn(err); }
  finally {
    // 途中で出来事に呼ばれた人は、そちらに任せる
    if (a.errand && !a.borrowed && a.gen === g) { a.busy = false; a.errand = false; hold(a, null); a.gen = null; }
    errandRunning = Math.max(0, errandRunning - 1);
  }
}
// 着手した依頼書を、Claude が保管室へ受け取りに行く（承認待ちの棚 → Obsidianくん → Claude）
async function pickUp(label) {
  const cl = present('claude'), ob = present('obsidian');
  if (!cl && !ob) return;
  effects.pendPlus++; effects.pendT = performance.now(); let taken = false;
  const take = () => { if (!taken) { taken = true; effects.pendPlus--; if (demo) demo.pend = Math.max(0, (demo.pend || 0) - 1); } };
  try {
    await borrow([cl && 'claude', ob && 'obsidian'].filter(Boolean), async () => {
      if (cl) say(A.claude, pick(['承認が出た。依頼書を受け取りに行こう', 'よし、取りかかる前に受け取りに行こう']), 3400, false);
      const fetch = ob ? (async () => { await walkTo(A.obsidian, SHELF_SPOT); await wait(500); hold(A.obsidian, 'doc'); take(); await walkTo(A.obsidian, COUNTER_IN); })() : null;
      if (!cl) { await fetch; await wait(800); hold(A.obsidian, null); await walkTo(A.obsidian, ARCHIVE_SPOT); return; }
      await walkTo(A.claude, ARCHIVE_VISIT);
      say(A.claude, '依頼書来てる？', 3000, false);
      await Promise.all([fetch, wait(1500)]);
      if (ob) {
        hush(A.claude);
        say(A.obsidian, label ? `来てるよ。「${short(label, 12)}」、承認済み。どうぞ` : '来てるよ。承認済みの1件、どうぞ', 3400, false);
        await wait(1600);
        hold(A.obsidian, null);
      } else { await walkTo(A.claude, SHELF_SPOT); take(); }
      hold(A.claude, 'doc'); if (ob) hush(A.obsidian);
      say(A.claude, pick(['受け取った。取りかかるね', 'ありがとう。まず全体を読む']), 3000, false);
      await wait(900);
      await Promise.all([walkTo(A.claude, seatOf(BY.claude)), ob ? walkTo(A.obsidian, ARCHIVE_SPOT) : null]);
      hold(A.claude, null);
    });
  } finally { take(); }
}
async function playEvent(e) {
  const label = e.label ? String(e.label).slice(0, 30) : '';
  switch (e.type) {
    case 'incident': { // 日替わりの小さな事件
      const inc = e.inc; if (!inc) break;
      if (inc.need.some(id => !present(id))) break; // 主役がいないときは起きない
      toast(`${inc.icon} 今日の小さな事件：${dispName(inc.title)}`);
      await inc.run();
      break;
    }
    case 'work': { // Muse（るる）が作業を始めた（できごと.md の「作業」）
      const tt = jst(nowMs());
      museManual = { text: label || '作業', ymd: tt.ymd, start: tt.min };
      if (present('rascalulu')) say(A.rascalulu, `${short16(label || '作業')}、${pick(['取りかかるね', '始めるよ'])}`);
      break;
    }
    case 'work_done': case 'work_fail': { // v13：るるの作業の結果（できごと.md の「作業完了」「作業失敗」）。今日の予定の ✓／✕ になる
      if (museManual && (museManual.text === label || sameTask(museManual.text, label))) museManual = null;
      flashCard('planList');
      if (present('rascalulu')) say(A.rascalulu, e.type === 'work_done' ? `${short16(label || '作業')}、${pick(['終わったよ', '完了！'])}` : `${short16(label || '作業')}、うまくいかなかった…`);
      break;
    }
    case 'newspaper': {
      if (!present('rascalulu')) { flashPaper(); break; }
      // ラスカるるが玄関で受け取り → ミニたくに渡す → ミニたくが掲示板に貼る（ミニたくがいなければ自分で貼る）
      const mt = present('minitaku');
      await borrow(mt ? ['rascalulu', 'minitaku'] : ['rascalulu'], async () => {
        say(A.rascalulu, pick(['朝刊取ってくる！', '未来を受け取りに行ってくる！']));
        await walkTo(A.rascalulu, DOOR_IN);
        hold(A.rascalulu, 'paper');
        if (mt) {
          await walkTo(A.rascalulu, exitOf(BY.minitaku));
          hold(A.rascalulu, null); hold(A.minitaku, 'paper');
          say(A.rascalulu, pick(linesFor('morning', 'rascalulu')));
          await wait(1600);
          say(A.minitaku, pick(['受け取った。貼ってくる', 'ありがとう、掲示板に貼るね']));
          await Promise.all([walkTo(A.minitaku, BOARD_SPOT), walkTo(A.rascalulu, seatOf(BY.rascalulu))]);
          hold(A.minitaku, null);
          say(A.minitaku, pick(['朝刊、貼ったよ。読んでね', '今日の朝刊、掲示板にあります']));
        } else {
          await walkTo(A.rascalulu, BOARD_SPOT);
          hold(A.rascalulu, null);
          say(A.rascalulu, pick(linesFor('morning', 'rascalulu')));
        }
        flashPaper();
        await wait(2500);
      });
      break;
    }
    case 'stamp_new': { // LINEスタンプの新しいセット（v14）：担当の Rascalulu が代表（ミニしば）の机へ知らせに来る
      if (!present('rascalulu')) await waitUntil(() => present('rascalulu'), 8000);
      if (!present('rascalulu')) break;
      const r = A.rascalulu, boss = present('chibishiba');
      flashCard('stampBox');
      await borrow(['rascalulu'], async () => {
        if (boss) await walkTo(r, exitOf(BY.chibishiba));
        say(r, `LINEスタンプの新しいセット${label ? `「${short(label, 10)}」` : ''}できたよ！`, 4200, false);
        popSign(boss ? exitOf(BY.chibishiba) : exitOf(BY.rascalulu), '🎨 新作スタンプ', '#2fb36b');
        await wait(2200);
        if (boss) { say(A.chibishiba, pick(['いいね。審査、通るといいな', 'お、見せて見せて', 'ナイス。次は審査だ']), 3400, false); hop(A.chibishiba); }
        await wait(1800);
        if (boss) await walkTo(r, seatOf(BY.rascalulu));
      });
      break;
    }
    case 'stamp_ok': { // 審査通過（v14）：ミニしば・ミニたくが Rascalulu の机へお祝いに来る
      const r = present('rascalulu') ? A.rascalulu : null;
      const fans = ['chibishiba', 'minitaku'].filter(present);
      flashCard('stampBox');
      if (r) say(r, `LINEスタンプ${label ? `「${short(label, 10)}」` : ''}、審査通ったよ！`, 4200, false);
      if (!fans.length) { if (r) hop(r); break; }
      const spot = exitOf(BY.rascalulu);
      await borrow(fans, async () => {
        await Promise.all(fans.map((id, i) => walkTo(A[id], [spot[0] + (i ? 1.1 : -0.2), spot[1] + (i ? 0.2 : 0.9)])));
        burst(70);
        popSign(spot, '🎉 審査通過', '#c77700');
        if (r) hop(r);
        fans.forEach(id => hop(A[id]));
        if (fans.includes('chibishiba')) say(A.chibishiba, pick(['おめでとう！いよいよ販売だ', 'やったな。お祝いだ']), 3400, false);
        await wait(900);
        if (fans.includes('minitaku')) say(A.minitaku, pick(['おめでとう！スタンプ使うね', '通った！最高！']), 3400, false);
        await wait(2600);
        await Promise.all(fans.map(id => walkTo(A[id], seatOf(BY[id]))));
      });
      break;
    }
    case 'stamp_sales': { // 月の売上（v14）：Rascalulu が席で知らせる（月の合計だけ）
      flashCard('stampBox');
      if (!present('rascalulu')) break;
      const r = A.rascalulu, mo = e.ym ? Number(e.ym.slice(5)) : null;
      say(r, `LINEスタンプ、${mo ? mo + '月は' : ''}${e.yen != null ? fmtNum(e.yen) + '円' : label}だったよ`, 4600, false);
      popSign(exitOf(BY.rascalulu), `💴 ${mo ? mo + '月 ' : ''}${e.yen != null ? fmtNum(e.yen) + '円' : ''}`, '#2fb36b');
      hop(r);
      await wait(2400);
      if (present('minitaku')) say(A.minitaku, pick(['コツコツ積み上がってる', 'リアルな数字、いいね', '次の月も楽しみ']), 3400, false);
      await wait(1800);
      break;
    }
    case 'patrol': { // 巡回（v12）：担当（meguru＝ミニたく、ちびたく＝Rascalulu）がボードの前で確かめて、件数を一言
      const ac = acctOf(e.acct), oid = ac ? ac.owner : 'rascalulu', m = A[oid];
      flashInsta(e.acct);
      if (!present(oid)) await waitUntil(() => present(oid), 8000);
      if (!present(oid)) break;
      const line = e.res === 'stopped' ? `${ac ? ac.name + 'の' : ''}巡回、制限で中止だった` : e.res === 'none' ? `${ac ? ac.name + '、' : ''}今日は収穫なし` : `${ac ? ac.name + 'の' : ''}ネタ、${e.n != null ? e.n + '件' : ''}拾えたよ`;
      await borrow([oid], async () => {
        await walkTo(m, BOARD_SPOT);
        say(m, pick(['どれどれ…', 'ボードで確認、と']), 2400, false); await wait(1800);
        say(m, line, 4200, false); hop(m);
        popSign(BOARD_SPOT, e.res === 'ok' && e.n != null ? `📱 ${ac ? ac.name : ''} ${e.n}件` : e.res === 'none' ? '📱 収穫なし' : '📱 中止', e.res === 'stopped' ? '#c77700' : '#2fb36b');
        await wait(2600);
        await walkTo(m, seatOf(BY[oid]));
      });
      break;
    }
    case 'post': { // 投稿：そのアカウントの担当が投稿ボタンを押す（meguru＝ミニたく、ちびたく＝Rascalulu、トラスト＝ミニしば。書いていなければミニたく）
      const ac = acctOf(e.acct), oid = ac ? ac.owner : 'minitaku', m = A[oid];
      flashInsta(e.acct);
      if (!present(oid)) await waitUntil(() => present(oid), 8000); // 用事で玄関の外などにいるときは、戻るのを少し待つ
      if (!present(oid)) { flashCard('routines'); break; }
      const fan = oid === 'chibishiba' ? (present('minitaku') ? 'minitaku' : null) : (present('chibishiba') ? 'chibishiba' : null);
      await borrow([oid, fan].filter(Boolean), async () => {
      say(m, label ? `${ac ? ac.name + '：' : ''}${short(label, 12)}、いくよ！` : ac ? `${ac.name}、投稿するよ。3、2、1…` : pick(['よし、投稿ボタンは任せて', '押すよ。3、2、1…']));
      await wait(1600);
      popSign(exitOf(BY[oid]), ac ? `✓ ${ac.name} 投稿完了` : '✓ 投稿完了');
      flashCard('routines');
      hop(m); if (fan) hop(A[fan]);
      say(m, pick(linesFor('post', oid)));
      await wait(900);
      if (fan) say(A[fan], pick(fan === 'chibishiba' ? ['いい仕事だ。次も頼む', 'ナイス。いい1本だ'] : ['代表、ナイス投稿！', 'いい1本！']));
      await wait(2000);
      });
      break;
    }
    case 'moc': { // 新しい依頼書：Rascalulu が Obsidianくんに手渡し、承認待ちの棚へ。Claude はまだ来ない（たくみの承認待ち）
      const ob = present('obsidian'), ra = present('rascalulu'), nm = label ? `「${short(label, 12)}」` : '依頼書';
      if (!ob && !ra) break;
      effects.pendMinus++; effects.pendT = performance.now(); let placed = false;
      const place = () => { if (!placed) { placed = true; effects.pendMinus--; if (demo) demo.pend = (demo.pend || 0) + 1; } };
      try {
        await borrow([ra && 'rascalulu', ob && 'obsidian'].filter(Boolean), async () => {
          if (ra) {
            hold(A.rascalulu, 'doc');
            say(A.rascalulu, pick(['新しい依頼書が届いたよ。保管室へ持っていくね', '依頼書、届けてくる']), 3400, false);
            await Promise.all([walkTo(A.rascalulu, ARCHIVE_VISIT), ob ? walkTo(A.obsidian, COUNTER_IN) : null]);
            say(A.rascalulu, `${nm}、これ頼むね`, 3400, false);
            await wait(1700);
            hold(A.rascalulu, null);
          }
          const keeper = ob ? A.obsidian : A.rascalulu;
          if (ob) {
            hold(A.obsidian, 'doc'); if (ra) hush(A.rascalulu);
            say(A.obsidian, pick(['預かった。承認待ちの棚に置くね', '了解。代表の承認が出るまで預かるね']), 3400, false);
            await wait(1300);
          }
          const back = ra && ob ? walkTo(A.rascalulu, seatOf(BY.rascalulu)) : null;
          await walkTo(keeper, SHELF_SPOT);
          hold(keeper, null); place();
          say(keeper, pick(['承認待ちの棚に置いたよ', '棚に置いた。承認が出たら渡すね']), 3400, false);
          await wait(1600);
          await Promise.all([back, ob ? walkTo(A.obsidian, ARCHIVE_SPOT) : walkTo(A.rascalulu, seatOf(BY.rascalulu))]);
        });
      } finally { place(); }
      break;
    }
    case 'start': // 着手：たくみが承認（「依頼書確認して」）→ Claude が保管室へ受け取りに行く
      await pickUp(label);
      break;
    case 'dm':
      if (!present('rascalulu')) break;
      await borrow(['rascalulu'], async () => {
        say(A.rascalulu, pick(['あ、だれか来た', 'ピンポン？見てくるね']));
        await walkTo(A.rascalulu, DOOR_IN);
        hold(A.rascalulu, 'letter');
        say(A.rascalulu, 'お手紙が来たよ');
        await wait(900);
        await walkTo(A.rascalulu, exitOf(BY.minitaku));
        hold(A.rascalulu, null);
        say(A.rascalulu, 'ミニたくにお手紙だよ');
        await wait(1300);
        say(A.minitaku, pick(['ありがとう、あとでじっくり読む', 'おっ、うれしい。あとで読むね'])); hop(A.minitaku);
        await wait(1800);
      });
      break;
    case 'done': {
      if (e.missed) await pickUp(label); // 5分の読み取りの間に着手から完了まで終わったときは、受け取りから続けて見せる
      say(A.claude, label ? `「${short(label, 14)}」完了。次の山はどれ？` : pick(['完了。次の山はどれ？', '終わった。テストも静かだ']), 3400, false);
      // 関係者（依頼を出した側・受け渡し係・代表）が Claude の机に集まって祝う
      const ex = exitOf(BY.claude);
      const spots = { rascalulu: [ex[0] + 0.9, ex[1] + 0.3], minitaku: [ex[0] - 0.8, ex[1] - 0.2], chibishiba: [ex[0] + 0.2, ex[1] - 0.9], obsidian: ex };
      const crew = Object.keys(spots).filter(id => present(id));
      if (present('claude') && crew.length) await borrow(crew, async () => {
        await Promise.all(crew.map(id => walkTo(A[id], spots[id])));
        burst(70); actors.forEach(a => { if (present(a.c.id)) hop(a); });
        if (present('chibishiba')) say(A.chibishiba, pick(['いい仕事だ。みんなで祝おう', 'よくやった。拍手！']), 3400, false);
        await wait(1500);
        if (present('rascalulu')) say(A.rascalulu, pick(['おつかれさま！', 'やったね、お知らせしとく！']), 3400, false);
        await wait(1500);
        if (present('minitaku')) say(A.minitaku, pick(['ありがとう！助かった', 'これで前に進める']), 3400, false);
        await wait(1500);
        await Promise.all(crew.filter(id => id !== 'obsidian').map(id => walkTo(A[id], seatOf(BY[id]))));
      });
      else { actors.forEach(a => { if (present(a.c.id)) hop(a); }); await wait(1200); }
      // 完了書の受け渡し：Claude が保管室へ届け、Obsidianくんが棚にしまう
      const cl = present('claude'), ob = present('obsidian');
      if (cl || ob) await borrow([cl && 'claude', ob && 'obsidian'].filter(Boolean), async () => {
        if (cl) {
          hold(A.claude, 'doc');
          await Promise.all([walkTo(A.claude, ARCHIVE_VISIT), ob ? walkTo(A.obsidian, COUNTER_IN) : null]);
          say(A.claude, pick(['完了書、届けに来たよ', '完了書です。しまっておいて']), 3400, false);
          await wait(1600);
          hold(A.claude, null);
        }
        if (ob) {
          hold(A.obsidian, 'doc'); if (cl) hush(A.claude);
          say(A.obsidian, pick(['受け取った。棚にしまうね', 'おつかれさま。索引をつけてしまうね']), 3400, false);
          await wait(1200);
          const back = cl ? walkTo(A.claude, seatOf(BY.claude)) : null;
          await walkTo(A.obsidian, [ARCHIVE_SPOT[0] + 1.2, ARCHIVE_SPOT[1] + 1.1]);
          hold(A.obsidian, null);
          popSign([27.0, 4.6], '📁 完了書を保管', '#2fb36b', 3200);
          say(A.obsidian, pick(['完了書、棚の特等席にしまった', '完了書、索引つきで保管したよ']), 3400, false);
          await wait(1700);
          await Promise.all([back, walkTo(A.obsidian, ARCHIVE_SPOT)]);
        } else if (cl) await walkTo(A.claude, seatOf(BY.claude));
      });
      break;
    }
    case 'consult':
      if (!present('chappy')) break;
      await borrow(['minitaku'], async () => {
        if (present('minitaku')) {
          hold(A.minitaku, 'doc');
          await walkTo(A.minitaku, exitOf(BY.chappy));
          say(A.minitaku, label ? `「${short(label, 12)}」どう思う？` : 'チャッピー、どう思う？');
          await wait(1800);
        }
        say(A.chappy, pick(['反対意見も用意してあるよ', 'いいね。でも別の角度からも見よう', 'まず小さく試すのはどう？'])); hop(A.chappy);
        await wait(2200);
        if (present('minitaku')) { say(A.minitaku, pick(['なるほど、それでいこう', '視界が広がった。ありがとう'])); hold(A.minitaku, null); await wait(1600); }
      });
      break;
    case 'research':
      if (!present('gemini')) break;
      await borrow(['gemini'], async () => {
        say(A.gemini, pick(['調べてくる！虫眼鏡よし', '裏取りしてくるね']));
        await walkTo(A.gemini, ARCHIVE_SPOT);
        await wait(900);
        hold(A.gemini, 'doc');
        say(A.gemini, pick(['資料、そろった', 'これで裏が取れた']));
        if (present('minitaku')) {
          await walkTo(A.gemini, exitOf(BY.minitaku));
          hold(A.gemini, null);
          say(A.gemini, pick(['調査完了。星3つ分の発見', '比べてみたら、面白い差が出た', 'まとめ、渡すね']));
          await wait(1700);
          say(A.minitaku, pick(['ありがとう、これで決められる', '助かる！すぐ使う'])); hop(A.minitaku);
          await wait(1600);
        } else {
          await walkTo(A.gemini, seatOf(BY.gemini)); hold(A.gemini, null);
          say(A.gemini, pick(['調査完了。星3つ分の発見', '比べてみたら、面白い差が出た'])); await wait(1600);
        }
      });
      break;
    case 'remind': { // 予定の10分前：担当キャラが代表の机へ知らせに来る（代表の予定と、代表が担当のものは Rascalulu が知らせる）
      const x = e.item || {}, line = remindLine(x);
      flashCard('planList');
      const tid = x.who !== 'chibishiba' && present(x.who) ? x.who : present('rascalulu') ? 'rascalulu' : null;
      if (!tid) { addLocalChat('rascalulu', line); break; }
      const o = A[tid], boss = present('chibishiba');
      await borrow([tid], async () => {
        if (boss) await walkTo(o, exitOf(BY.chibishiba));
        say(o, line, 4200, false); addLocalChat(tid, line, boss ? 'chibishiba' : undefined);
        await wait(2000);
        if (boss) { say(A.chibishiba, pick(['了解、準備しておく', 'ありがとう、忘れるところだった', 'よし、時間どおりにいこう', '助かる。すぐ動く'])); hop(A.chibishiba); }
        await wait(1800);
        if (boss) await walkTo(o, seatOf(BY[tid]));
      });
      break;
    }
    case 'boost': { // 伸びた：担当キャラが代表の机へ知らせに来て、みんなで喜ぶ（アカウントを書いていなければ、いままでどおり）
      const ac = acctOf(e.acct);
      flashInsta(e.acct);
      if (ac && present(ac.owner)) {
        const o = A[ac.owner], boss = ac.owner !== 'chibishiba' && present('chibishiba');
        await borrow([ac.owner], async () => {
          say(o, `${ac.name}の投稿が伸びてる！${boss ? '知らせてくる' : ''}`);
          if (boss) { await walkTo(o, exitOf(BY.chibishiba)); say(o, `代表、${ac.name}${label ? 'の「' + short(label, 10) + '」' : ''}が伸びてるよ！`); await wait(1400); }
          burst(160);
          popSign(exitOf(BY[boss ? 'chibishiba' : ac.owner]), `↑ ${ac.name} 伸びてる！`, '#e8873a', 4000);
          actors.forEach(a => { if (present(a.c.id)) hop(a); });
          await wait(900);
          if (boss) say(A.chibishiba, pick(['数字はあとからついてくる、だろ？', 'いい仕事だ。何が効いたか教えてくれ', 'よし、この調子だ']));
          await wait(2200);
          if (boss) await walkTo(o, seatOf(BY[ac.owner]));
        });
        break;
      }
      const who = present('rascalulu') ? A.rascalulu : A.minitaku;
      say(who, label ? `${short(label, 12)}が伸びてる！` : '投稿が伸びてる！');
      await wait(1200);
      burst(160);
      popSign(exitOf(BY.minitaku), '↑ 伸びてる！', '#e8873a', 4000);
      actors.forEach(a => { if (present(a.c.id)) hop(a); });
      await wait(900);
      if (present('minitaku')) say(A.minitaku, pick(['やった！届いてる！', 'よし、狙いどおり']));
      await wait(800);
      if (present('chibishiba')) say(A.chibishiba, pick(['数字はあとからついてくる、だろ？', 'いい仕事だ']));
      await wait(2200);
      break;
    }
    case 'milestone': { // 節目：全員でお祝い＋発信ボードに印（アカウントを書いたとき）
      const ac = acctOf(e.acct);
      flashInsta(e.acct);
      if (ac && present(ac.owner)) say(A[ac.owner], `${ac.name}、節目だよ！${label ? short(label, 12) : ''}`);
      const go = present('rascalulu');
      if (go) await borrow(['rascalulu'], async () => {
        say(A.rascalulu, pick(['ケーキ取ってくる！', 'お祝いの準備、行ってくる！']));
        await walkTo(A.rascalulu, DOOR_IN);
        hold(A.rascalulu, 'cake');
        await walkTo(A.rascalulu, CAKE_SPOT);
        hold(A.rascalulu, null);
      });
      effects.cakeUntil = performance.now() + 10 * 60 * 1000; // 置いたケーキは10分テーブルに残す
      burst(110);
      actors.forEach(a => { if (present(a.c.id)) hop(a); });
      say(A.rascalulu, label ? `${ac ? ac.name + 'の' : ''}「${short(label, 12)}」おめでとう！` : ac ? `${ac.name}、おめでとう！` : 'ケーキだよ！');
      await wait(1200);
      if (present('claude')) say(A.claude, pick(['おめでとう。静かに、でも全力で', 'おめでとう！']));
      await wait(900);
      if (present('minitaku')) say(A.minitaku, pick(['みんなでいただこう', 'ケーキは写真を撮ってから！']));
      await wait(2200);
      break;
    }
    default: {
      const a = A[(castOf(e.who) || {}).id] || A.rascalulu;
      say(a, e.text || label || 'おしらせ');
      await wait(1500);
    }
  }
}

/* イベント → AIチャットの行 */
const q = s => (s ? `「${s}」` : '');
// 着手（受け取り）の会話：Claude が聞いて、Obsidianくんが渡す
const startLines = (l, P) => [{ who: 'claude', to: 'obsidian', text: P(['依頼書来てる？', '承認の出た依頼書、来てる？']) }, { who: 'obsidian', to: 'claude', text: `来てるよ。${l ? q(l) + '、' : ''}承認済み。どうぞ` }, { who: 'claude', text: P(['受け取った。取りかかるね', 'ありがとう。まず全体を読む', '受け取った。静かに燃えてる']) }];
function chatFromEvent(e, used) {
  if (Array.isArray(e.chat)) return e.chat.map(x => ({ who: x.who, to: x.to, text: x.text }));
  const l = e.label ? String(e.label) : '';
  // 同じ出来事にはいつも同じ文。ただし直前までに使った文は避ける（描き直しても同じ順で選ぶので結果は変わらない）
  const seed = `${e.id || ''}|${e.at || ''}|${e.type}|${l}`;
  let salt = 0;
  const P = arr => {
    const first = pickBy(seed + '#' + (salt++), arr);
    if (!used) return first;
    let i = arr.indexOf(first);
    for (let k = 0; k < arr.length && used.has(arr[i]); k++) i = (i + 1) % arr.length;
    used.add(arr[i]); if (used.size > 12) used.delete(used.values().next().value);
    return arr[i];
  };
  switch (e.type) {
    case 'work_done': return [{ who: 'rascalulu', text: `${l ? l + '、' : ''}${P(['終わったよ', '完了。記録しておいた', 'できた。次にいくね'])}` }];
    case 'work_fail': return [{ who: 'rascalulu', text: `${l ? l + '、' : ''}${P(['うまくいかなかった。あとで見直すね', '失敗しちゃった。記録に残しておく'])}` }];
    case 'work': return [{ who: 'rascalulu', text: `${l ? l + '、' : ''}${P(['いま取りかかってるよ', 'はじめたよ。終わったら知らせるね', 'スタート。静かに進めてる', '始めます。時刻どおり', '手をつけたよ。少し席を外すね'])}` }];
    case 'newspaper': return [{ who: 'rascalulu', text: l ? `朝刊を貼ったよ：${l}` : P(['朝刊、今日も未来が来てるよ', '朝刊とどいたよ。{minitaku}が掲示板に貼ってくれた', '朝刊とどいたよ。あったかいうちにどうぞ', '今日のAIニュース、掲示板にあるよ', '一面から読んでね。解説つきだよ']) }];
    case 'post': if (acctOf(e.acct)) { const ac = acctOf(e.acct); return [{ who: ac.owner, text: `【${ac.name}】${l ? l + '、' : ''}${P(['投稿完了。届け、タイムラインの向こうへ', '投稿したよ。あとは反応を待つだけ', '出したよ。表紙、自信あり', '投稿完了。次のネタももう考えてる'])}` }, { who: ac.owner === 'chibishiba' ? 'minitaku' : 'chibishiba', text: P(['いい仕事だ。次も頼む', 'ナイス。いい1本だ', 'いい流れだ。続けよう']) }]; }
      return [{ who: 'minitaku', text: `${l ? l + '、' : ''}${P(['投稿完了。届け、タイムラインの向こうへ', '投稿したよ。ボタンは任せてって言ったでしょ', '投稿完了。あとは反応を待つだけ', '出したよ。表紙、自信あり', '投稿完了。次のネタももう考えてる'])}` }, { who: 'chibishiba', text: P(['いい仕事だ。次も頼む', 'ナイス。いい1本だ', 'よし。数字はあとからついてくる', '時刻どおり。さすがだ', 'いい流れだ。続けよう']) }];
    case 'moc': return [{ who: 'rascalulu', to: 'obsidian', text: `依頼書${q(l)}、これ頼むね` }, { who: 'obsidian', to: 'rascalulu', text: P(['預かった。承認待ちの棚に置くね', '了解。代表の承認が出るまで預かるね', '承認待ちの棚に置いたよ。承認が出たら渡す']) }];
    case 'stamp_new': return [{ who: 'rascalulu', to: 'chibishiba', text: `LINEスタンプの新しいセット${l ? `「${short(l, 14)}」` : ''}、できたよ！` }, { who: 'chibishiba', to: 'rascalulu', text: P(['いいね。審査、通るといいな', 'お、見せて見せて', 'ナイス。次は審査だね']) }];
    case 'stamp_ok': return [{ who: 'rascalulu', text: `LINEスタンプ${l ? `「${short(l, 14)}」` : ''}、審査通ったよ！` }, { who: 'chibishiba', to: 'rascalulu', text: P(['おめでとう！いよいよ販売だ', 'やったな。お祝いだ']) }, { who: 'minitaku', to: 'rascalulu', text: P(['おめでとう！スタンプ使うね', '通った！最高！']) }];
    case 'stamp_sales': return [{ who: 'rascalulu', text: `LINEスタンプ、${e.ym ? Number(e.ym.slice(5)) + '月の売上は' : '月の売上は'}${e.yen != null ? fmtNum(e.yen) + '円' : l}だったよ` }, { who: 'minitaku', to: 'rascalulu', text: P(['コツコツ積み上がってる', 'リアルな数字、いいね', '次の月も楽しみ']) }];
    case 'patrol': { const ac = acctOf(e.acct), who = ac ? ac.owner : 'rascalulu', nm = ac ? ac.name : '';
      if (e.res === 'stopped') return [{ who, text: `【${nm || '巡回'}】巡回は制限で中止。また次回！` }];
      if (e.res === 'none') return [{ who, text: `【${nm || '巡回'}】${P(['今日は収穫なし。こういう日もある', '今日は収穫なし。明日また見に行くね'])}` }];
      return [{ who, text: `【${nm || '巡回'}】ネタ、${e.n != null ? e.n + '件' : ''}拾えたよ` }]; }
    case 'start': return startLines(l, P);
    case 'dm': return [{ who: 'rascalulu', to: 'minitaku', text: P(['お手紙が届いたよ（中身はここには出しません）', 'ミニたく宛てにお手紙だよ（中身はないしょ）']) }];
    case 'done': return [...(e.missed ? startLines(l, P) : []), { who: 'claude', text: `${q(l) || '依頼'}、${P(['完了。次の山はどれ？', '完了。テストも静かだ', '終わった。いい手ごたえ', '完了。画面でも確かめたよ', '終わったよ。レポートも書いた'])}` }, { who: 'claude', to: 'obsidian', text: P(['完了書、届けに来たよ', '完了書です。しまっておいて']) }, { who: 'obsidian', to: 'claude', text: P(['完了書、棚の特等席にしまった', '完了書、索引つきで保管したよ', '記録は未来の自分への手紙。しまっておいた', 'レポートとリンクでつないだよ']) }];
    case 'consult': return [{ who: 'minitaku', to: 'chappy', text: `${q(l) || 'これ'}、${P(['どう見える？', '相談したい', 'ちょっと意見ちょうだい', '反対意見を聞かせて', 'この方向で合ってる？'])}` }, { who: 'chappy', text: P(['反対意見も用意してあるよ', 'いいね。でも別の角度からも見よう', '迷ったら、まず小さく試そう', '読む人の立場で見直そう', '弱点を先につぶしておこう']) }];
    case 'research': return [{ who: 'gemini', text: `${q(l) || '調査'}、${P(['調査完了。星3つ分の発見', '裏取りまで済ませたよ', '比べてみたら、面白い差が出た', '資料、{minitaku}に渡したよ', '出どころを2つ確かめた'])}` }];
    case 'boost': if (acctOf(e.acct)) { const ac = acctOf(e.acct); return [{ who: ac.owner, to: ac.owner === 'chibishiba' ? undefined : 'chibishiba', text: `【${ac.name}】投稿が伸びてるよ！${l ? '（' + l + '）' : ''}` }, { who: ac.owner === 'chibishiba' ? 'minitaku' : 'chibishiba', text: P(['数字はあとからついてくる、だろ？', 'いい仕事だ。次も頼む', 'よし、この調子だ', '何が効いたか、あとで振り返ろう']) }]; }
      return [{ who: 'rascalulu', text: `投稿が伸びてるよ！${l ? '（' + l + '）' : ''}` }, { who: 'chibishiba', text: P(['数字はあとからついてくる、だろ？', 'いい仕事だ。次も頼む', 'よし、この調子だ', '何が効いたか、あとで振り返ろう']) }];
    case 'milestone': if (acctOf(e.acct)) { const ac = acctOf(e.acct); return [{ who: ac.owner, text: `【${ac.name}】節目だよ！${l ? l + '。' : ''}` }, { who: 'rascalulu', text: 'ケーキを用意したよ。みんなでお祝い！' }, { who: 'claude', text: P(['おめでとう。静かに、でも全力で', 'おめでとう。ここまでの記録、Obsidianくんに頼もう']) }]; }
      return [{ who: 'rascalulu', text: `節目だよ！${l ? l + '。' : ''}ケーキを用意したよ` }, { who: 'claude', text: P(['おめでとう。静かに、でも全力で', 'おめでとう。ここまでの記録、Obsidianくんに頼もう']) }];
    default: return e.text ? [{ who: e.who || 'rascalulu', text: e.text }] : (l ? [{ who: e.who || 'rascalulu', text: l }] : []);
  }
}

/* ---------- state.json の取得 ---------- */
const SEEN_KEY = 'office.seen.v1';
let seen = null;
try { const s = JSON.parse(localStorage.getItem(SEEN_KEY) || 'null'); if (Array.isArray(s)) seen = new Set(s); } catch (_) {}
function saveSeen() { try { localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-400))); } catch (_) {} }

function sources() {
  const list = [];
  if (CFG.owner && CFG.repo && !qs.has('local')) {
    // raw を先に読む（回数の上限がない。数分古いことはある）。読めないときだけ API（1時間に60回まで）
    list.push({ url: `https://raw.githubusercontent.com/${CFG.owner}/${CFG.repo}/${CFG.branch}/${CFG.path}?t=${Date.now()}`, init: { cache: 'no-store' }, name: 'GitHub' });
    list.push({ url: `https://api.github.com/repos/${CFG.owner}/${CFG.repo}/contents/${CFG.path}?ref=${encodeURIComponent(CFG.branch)}`,
      init: { cache: 'no-cache', headers: { Accept: 'application/vnd.github.raw+json' } }, name: 'GitHub' });
  }
  list.push({ url: `state.json?t=${Date.now()}`, init: { cache: 'no-store' }, name: 'ページ同梱' });
  return list;
}
function secsOf(v) {
  return (Array.isArray(v) ? v : []).filter(x => x && typeof x.name === 'string').slice(0, 6)
    .map(x => { const items = (Array.isArray(x.items) ? x.items : []).filter(h => typeof h === 'string').slice(0, 6); const notes = Array.isArray(x.notes) ? x.notes : []; return { name: x.name.slice(0, 12), items, notes: items.map((_, i) => (typeof notes[i] === 'string' ? notes[i].slice(0, 80) : '')) }; })
    .filter(x => x.items.length);
}
function sanitize(s) {
  const o = (s && typeof s === 'object') ? s : {};
  const arr = v => Array.isArray(v) ? v : [];
  return {
    updated_at: o.updated_at || '',
    newspaper: {
      date: (o.newspaper && o.newspaper.date) || '',
      headlines: arr(o.newspaper && o.newspaper.headlines).filter(h => typeof h === 'string').slice(0, 36),
      sections: secsOf(o.newspaper && o.newspaper.sections),
      sample: !!(o.newspaper && o.newspaper.sample),
    },
    // 過去の号（本物の朝刊だけ。14号まで）
    newspaper_archive: arr(o.newspaper_archive).filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date))).slice(-14)
      .map(x => ({ date: x.date, sections: secsOf(x.sections), weather: typeof x.weather === 'string' ? x.weather : '' })).filter(x => x.sections.length),
    events: arr(o.events).filter(e => e && e.id).slice(-400), // 読み取り側の MAX_EVENTS（400）と合わせる（今週と先週の比較に14日分）
    // インスタの数（v11）：数は 0 以上の整数だけ、日付は YYYY-MM-DD だけ受け取る
    insta: (() => {
      const g = o.insta; if (!g || typeof g !== 'object') return null;
      const num = v => (Number.isInteger(v) && v >= 0 && v < 1e9 ? v : null), day = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null);
      const accounts = {};
      ACCTS.forEach(a => { const v = g.accounts && g.accounts[a.k]; if (v && typeof v === 'object') accounts[a.k] = { followers: num(v.followers), posts: num(v.posts), last: day(v.last) }; });
      return { date: day(g.date), accounts };
    })(),
    usage_history: arr(o.usage_history).filter(x => x && /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(String(x.h))).slice(-336)
      .map(x => ({ h: x.h, muse: Number.isInteger(x.muse) && x.muse >= 0 && x.muse <= 100 ? x.muse : null, claude: Number.isInteger(x.claude) && x.claude >= 0 && x.claude <= 100 ? x.claude : null })),
    links: (() => { const l = o.links; if (!l || typeof l !== 'object') return {}; const out = {}; for (const k in l) if (typeof l[k] === 'string' && !isNaN(Date.parse(l[k]))) out[k] = l[k]; return out; })(),
    moc_flow: (() => {
      const f = o.moc_flow; if (!f || typeof f !== 'object') return null;
      const hr = v => (typeof v === 'number' && isFinite(v) && v >= 0 && v < 1e5 ? v : null);
      return { queue: arr(f.queue).map(hr).filter(v => v != null).slice(0, 40), working: arr(f.working).map(hr).filter(v => v != null).slice(0, 10),
        log: arr(f.log).filter(x => x && !isNaN(Date.parse(x.at)) && hr(x.lead_h) != null).slice(-200).map(x => ({ at: x.at, lead_h: x.lead_h, work_h: hr(x.work_h) })) };
    })(),
    insta_history: arr(o.insta_history).filter(x => x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.date))).slice(-90)
      .map(x => Object.fromEntries([['date', x.date], ...ACCTS.map(a => [a.k, Number.isInteger(x[a.k]) ? x[a.k] : null]), ...ACCTS.map(a => [a.k + '_posts', Number.isInteger(x[a.k + '_posts']) ? x[a.k + '_posts'] : null])])),
    // LINEスタンプ（v14）：セットの数（0以上の整数）と取得時刻だけ
    stamps: (() => {
      const g = o.stamps; if (!g || typeof g !== 'object') return null;
      const num = v => (Number.isInteger(v) && v >= 0 && v < 1e4 ? v : null);
      return { at: typeof g.at === 'string' && !isNaN(Date.parse(g.at)) ? g.at : null, draft: num(g.draft), review: num(g.review), sale: num(g.sale) };
    })(),
    // 代表の予定（v11）：今日から7日先まで。時刻は HH:MM
    // v13（2026-12-15 たくみ決定）：公開ページでは内容を出さない。state.json に内容があっても捨てて、時刻と「たくみん予定」だけ。内容は手元（?local）の plans.local.json から
    plans: arr(o.plans).filter(p => p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date)) && /^\d{2}:\d{2}$/.test(String(p.time))).slice(0, 40)
      .map(p => ({ date: p.date, time: p.time, text: '', approx: !!p.approx })),
    // 使用量（v11）：使用率（0〜100の整数）とリセット日時・取得時刻だけ受け取る
    usage: (() => {
      const u = o.usage; if (!u || typeof u !== 'object') return null;
      const P = v => (Number.isInteger(v) && v >= 0 && v <= 100 ? v : null), T = v => (typeof v === 'string' && !isNaN(Date.parse(v)) ? v : null);
      const out = {};
      if (u.muse && typeof u.muse === 'object') out.muse = { week: P(u.muse.week), reset: T(u.muse.reset), at: T(u.muse.at) };
      if (u.claude && typeof u.claude === 'object') out.claude = { five: P(u.claude.five), five_reset: T(u.claude.five_reset), week: P(u.claude.week), week_reset: T(u.claude.week_reset), at: T(u.claude.at) };
      return out;
    })(),
    chat: arr(o.chat).filter(m => m && m.text).slice(-100),
    status: (o.status && typeof o.status === 'object') ? o.status : {},
    tasks: arr(o.tasks).filter(t => t && t.title).slice(0, 30),
    posts: arr(o.posts).filter(p => p && (p.time || p.date)).slice(0, 30),
    routines: (() => {
      const r = (o.routines && typeof o.routines === 'object') ? o.routines : {};
      const ok = x => x && typeof x.text === 'string' && x.text.trim() && (x.every === 'hour' || parseHM(x.time) != null);
      return plainRoutines({
        daily: arr(r.daily).filter(ok).slice(0, 20),
        weekly: arr(r.weekly).filter(x => ok(x) && WD.includes(String(x.weekday || '').slice(0, 1))).slice(0, 20),
        monthly: arr(r.monthly).filter(x => ok(x) && x.day >= 1 && x.day <= 31).slice(0, 20),
      });
    })(),
    lines: (o.lines && typeof o.lines === 'object') ? o.lines : {},
    weather: (o.weather && typeof o.weather === 'object') ? o.weather : {},
    trophies: Math.max(0, Math.floor(Number(o.trophies) || 0)),
  };
}
async function fetchState() {
  let lastErr = null;
  for (const src of sources()) {
    try {
      const r = await fetch(src.url, src.init);
      if (!r.ok) { lastErr = new Error(src.name + ' ' + r.status); continue; }
      const data = sanitize(await r.json());
      applyState(data);
      setSync(src.name === 'GitHub' ? 'ok' : (CFG.owner ? 'warn' : 'ok'), `${src.name}から取得 ${clockText(jst(Date.now()))}`);
      return;
    } catch (err) { lastErr = err; }
  }
  setSync('ng', '取得できませんでした（前回の状態で表示中）');
  if (lastErr) console.warn(lastErr);
}
function applyState(next) {
  const first = !stateLoaded;
  state = next; stateLoaded = true;
  if (seen === null || qs.has('replay')) {
    if (seen === null) seen = new Set();
    if (qs.has('replay') && first) state.events.forEach(e => enqueue(e));
    state.events.forEach(e => seen.add(e.id));
    saveSeen();
  } else {
    const fresh = state.events.filter(e => !seen.has(e.id));
    fresh.forEach(e => { seen.add(e.id); enqueue(e); });
    if (fresh.length) saveSeen();
  }
  renderPaper(); renderChat(); renderTasks(); renderRoutines(); renderInsta(); renderHeader(jst(nowMs()));
  bgKey = '';
}

/* ---------- 発信ボード（v11）：3アカウントの、プロフィールでだれでも見える数だけ ---------- */
// 数は るる が MOC/オフィス/インスタ.md に書いたもの（Mac が5分ごとに読み取る）。ないときは「未取得」。古い数は「古い」と取得日を添えて薄く出す
const INSTA_STALE_DAYS = 3;
const fmtNum = n => (n == null ? '—' : n.toLocaleString('ja-JP'));
const mdOf = ymd => { const [, m, d] = String(ymd).split('-').map(Number); return `${m}/${d}`; };
const daysAgo = ymd => { const t = jst(nowMs()); return Math.round((Date.UTC(...t.ymd.split('-').map((v, i) => i === 1 ? v - 1 : +v)) - Date.UTC(...String(ymd).split('-').map((v, i) => i === 1 ? v - 1 : +v))) / 864e5); };
function sparkSvg(vals) { // フォロワー数の動き（取得した日ごと）
  const pts = vals.filter(v => v != null); if (pts.length < 2) return null;
  const lo = Math.min(...pts), hi = Math.max(...pts), W = 64, H = 18, n = vals.length - 1;
  const xy = vals.map((v, i) => v == null ? null : [i / n * W, H - 2 - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (H - 4)]).filter(Boolean);
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'ig-spark'); svg.setAttribute('aria-hidden', 'true');
  const pl = document.createElementNS(ns, 'polyline'); pl.setAttribute('points', xy.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ')); svg.appendChild(pl);
  const end = xy[xy.length - 1], c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', end[0]); c.setAttribute('cy', end[1]); c.setAttribute('r', 1.8); svg.appendChild(c);
  return svg;
}
function growthOf(k) {
  const h = (state.insta_history || []).filter(x => x[k] != null); if (h.length < 2) return null;
  const last = h[h.length - 1], lastT = Date.parse(last.date + 'T00:00:00+09:00');
  const ref = [...h].reverse().find(x => Date.parse(x.date + 'T00:00:00+09:00') <= lastT - 7 * 864e5) || h[0];
  const days = Math.round((lastT - Date.parse(ref.date + 'T00:00:00+09:00')) / 864e5); if (days < 1) return null;
  const df = last[k] - ref[k], dp = last[k + '_posts'] != null && ref[k + '_posts'] != null ? last[k + '_posts'] - ref[k + '_posts'] : null;
  return { days, df, base: ref[k], dp, perPost: dp ? df / dp : null };
}
/* ---------- 今週と先週の比較（2026-12-15 たくみ「もっとデータ分析感を」） ----------
   直近7日（今日まで）と、その前の7日を比べる。先週の記録がないときは差を出さない（作った数は出さない）
   ▲▼は増減の向きだけ。良い・悪いの色は付けない */
/* ---------- 巡回ネタ（v12） ----------
   るるが 巡回ネタ.md に書いたネタを、meguru／ちびたく に分けて日付ごとに。要旨・転用案・元の投稿へのリンク
   他人の投稿へのリンクを含むので、手元で開いたとき（?local）だけ。データは patrol.local.json（GitHub に送らない・公開ページでも出さない）
   公開に切り替えるときは、出す範囲（リンク・相手名）を たくみ に確かめ直す */
let patrolData = null, patrolKey = '';
async function loadPatrol() {
  if (!qs.has('local')) return;
  try { const r = await fetch('patrol.local.json?t=' + Date.now(), { cache: 'no-store' }); patrolData = r.ok ? await r.json() : { items: [] }; } catch (_) { patrolData = { items: [] }; }
  renderPatrol();
}
function renderPatrol() {
  const card = $('patrolCard'); if (!card) return;
  card.hidden = !qs.has('local'); if (card.hidden) return;
  const items = (patrolData && patrolData.items) || [];
  const skipped = (patrolData && patrolData.skipped) || [], nSkip = (patrolData && patrolData.n_skipped) || 0;
  const key = JSON.stringify([items, skipped, ACCTS.map(a => a.name)]); if (key === patrolKey) return; patrolKey = key;
  const note = $('patrolNote'), box = $('patrol'); box.textContent = '';
  const dates = [...new Set(items.map(x => x.date))].sort().reverse();
  note.textContent = dates.length ? `最新 ${dates[0].slice(5).replace('-', '/')}` : 'まだありません';
  // 書き方が違って読めなかった行（るるが見て直せるように、先頭だけ出す）
  if (nSkip) {
    const w = el('div', 'pt-warn');
    w.appendChild(el('p', null, `巡回ネタ.md に、読めなかった行が ${nSkip} 行あります。「日付 | アカウント | 要旨 | 転用案 | URL」の1行で書くと出ます`));
    const ul = el('ul'); skipped.slice(0, 3).forEach(t => ul.appendChild(el('li', null, t))); w.appendChild(ul);
    box.appendChild(w);
  }
  if (!dates.length) { box.appendChild(el('p', 'cht-empty', '巡回ネタはまだありません。るるが 巡回ネタ.md に書くと、ここに並びます')); return; }
  const md = ymd => { const [, m, d] = ymd.split('-').map(Number); return `${m}/${d}（${WD[new Date(Date.UTC(...ymd.split('-').map((v, i) => i === 1 ? v - 1 : +v))).getUTCDay()]}）`; };
  const RECENT = 3; // 直近3日分を開いて、それより前は「過去の分」に畳む
  const dayBlock = ymd => {
    const sec = el('section', 'pt-day'); sec.appendChild(el('h3', 'pt-date', md(ymd)));
    const cols = el('div', 'pt-cols');
    ACCTS.filter(a => a.k !== 'trust').forEach(a => {
      const col = el('div', 'pt-col'); col.appendChild(el('h4', 'pt-acct', a.name));
      const rows = items.filter(x => x.date === ymd && x.acct === a.k);
      if (!rows.length) col.appendChild(el('p', 'pt-none', '記録なし'));
      rows.forEach(x => {
        if (x.res === 'none') { col.appendChild(el('p', 'pt-none', '収穫なし')); return; }
        if (x.res === 'stopped') { col.appendChild(el('p', 'pt-none warn', x.note || '制限で中止')); return; }
        const it = el('div', 'pt-item');
        it.appendChild(el('p', 'pt-gist', x.gist || ''));
        if (x.idea) it.appendChild(el('p', 'pt-idea', `→ ${x.idea}`));
        if (x.url) { const ln = el('a', 'pt-link', '元の投稿 ↗'); ln.href = x.url; ln.target = '_blank'; ln.rel = 'noopener noreferrer'; it.appendChild(ln); }
        col.appendChild(it);
      });
      cols.appendChild(col);
    });
    sec.appendChild(cols); return sec;
  };
  dates.slice(0, RECENT).forEach(d => box.appendChild(dayBlock(d)));
  if (dates.length > RECENT) {
    const det = el('details', 'pt-past'); det.appendChild(el('summary', null, `過去の分（${dates.length - RECENT}日）`));
    dates.slice(RECENT).forEach(d => det.appendChild(dayBlock(d)));
    box.appendChild(det);
  }
}
if (qs.has('local')) { loadPatrol(); setInterval(loadPatrol, 60000); }
/* ---------- 代表の予定の内容（v13） ----------
   公開ページは時刻と「たくみん予定」だけ。内容は手元で開いたとき（?local）だけ plans.local.json から読む（GitHub に送らない・Netlify でも404）
   ログインしたときに出す方式は、Supabase のログイン者だけ読める表が要るので後回し（v13 レポート参照） */
let plansLocal = null, plansLocalAt = null;
async function loadPlansLocal() {
  if (!qs.has('local')) return;
  try {
    const r = await fetch('plans.local.json?t=' + Date.now(), { cache: 'no-store' }); const j = r.ok ? await r.json() : null;
    if (j && Array.isArray(j.items)) {
      plansLocal = j.items.filter(p => p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date)) && /^\d{2}:\d{2}$/.test(String(p.time))).slice(0, 40)
        .map(p => ({ date: p.date, time: p.time, text: typeof p.text === 'string' ? p.text.trim().slice(0, 30) : '', approx: !!p.approx }));
      plansLocalAt = typeof j.updated_at === 'string' ? j.updated_at : null;
    }
  } catch (_) {}
  if (typeof renderRoutines === 'function') renderRoutines();
}
const plansSrc = () => plansLocal || state.plans || [];
if (qs.has('local')) { loadPlansLocal(); setInterval(loadPlansLocal, 60000); }
let weekKey = '';
const dayStart = ms => { const t = jst(ms); return Date.UTC(t.y, t.mo - 1, t.d) - JST; };
function weekSpark(vals) { // 14日分。前の7日は薄く、直近7日は濃く
  const W = 140, H = 26, pts = vals.map((v, i) => v == null ? null : [i / 13 * W, v]).filter(Boolean);
  if (pts.length < 2) return null;
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])), Y = v => H - 3 - (hi === lo ? .5 : (v - lo) / (hi - lo)) * (H - 6);
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'wk-spark', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const seg = (from, to, cls) => { const p = pts.filter(q => q[0] >= from / 13 * W - .01 && q[0] <= to / 13 * W + .01); if (p.length > 1) sv('path', { d: p.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)},${Y(q[1]).toFixed(1)}`).join(''), class: cls, 'vector-effect': 'non-scaling-stroke' }, svg); };
  seg(0, 7, 'wk-prev'); seg(7, 13, 'wk-now');
  return svg;
}
function renderWeekCmp() {
  const box = $('weekCmp'); if (!box) return;
  const now = nowMs(), d0 = dayStart(now) - 13 * 864e5;
  const f = state.moc_flow || { log: [] }, ih = state.insta_history || [], uh = state.usage_history || [];
  const key = JSON.stringify([Math.floor(now / 600e3), (f.log || []).length, (state.events || []).length, ih.length && ih[ih.length - 1], uh.length && uh[uh.length - 1]]);
  if (key === weekKey) return; weekKey = key;
  const since = ms => ms >= d0 && ms <= now;
  const perDay = list => { const a = Array(14).fill(0); let first = Infinity; list.forEach(ms => { if (isFinite(ms)) first = Math.min(first, ms); if (since(ms)) a[Math.floor((ms - d0) / 864e5)]++; }); return { a, first }; };
  const sum = (a, i, j) => a.slice(i, j).reduce((x, y) => x + y, 0);
  const tiles = [];
  // 数えるもの（完了・出来事）：前の7日がまるごと記録の中にあるときだけ比べる
  const count = (label, list, unit) => {
    const { a, first } = perDay(list), cur = sum(a, 7, 14), prev = sum(a, 0, 7), full = first <= d0;
    const spark = a.map((v, i) => d0 + (i + 1) * 864e5 <= first ? null : v); // 記録が始まる前の日は0ではなく「なし」（線を引かない）
    tiles.push({ label, big: `${cur}${unit}`, diff: full ? cur - prev : null, prevText: full ? `先週 ${prev}${unit}` : null, unit, spark });
  };
  count('完了した依頼書', (f.log || []).map(x => Date.parse(x.at)), '件');
  count('出来事', (state.events || []).map(e => Date.parse(e.at)), '件');
  // フォロワー（3アカウントの合計）：日ごとの記録
  { const byDay = Array(14).fill(null), tot = x => ACCTS.every(a => x[a.k] != null) ? ACCTS.reduce((n, a) => n + x[a.k], 0) : null;
    ih.forEach(x => { const ms = Date.parse(x.date + 'T12:00:00+09:00'); if (since(ms) || (ms > now - 864e5 && ms <= now + 864e5)) { const i = Math.floor((ms - d0) / 864e5); if (i >= 0 && i < 14) byDay[i] = tot(x); } });
    const last = [...ih].reverse().find(x => tot(x) != null);
    const lastMs = last ? Date.parse(last.date + 'T12:00:00+09:00') : null;
    const ref = last && ih.find(x => x.date === jst(lastMs - 7 * 864e5).ymd && tot(x) != null);
    tiles.push({ label: 'フォロワー 3アカウント', big: last ? `${tot(last).toLocaleString('ja-JP')}人` : '—', diff: ref ? tot(last) - tot(ref) : null, prevText: ref ? `先週 ${tot(ref).toLocaleString('ja-JP')}人` : null, unit: '人', spark: byDay }); }
  // Claude の週の使用率：今の値と、ちょうど7日前の同じ時刻
  { const at = h => Date.parse(h.h + ':00:00+09:00'), cl = uh.filter(x => x.claude != null);
    const last = cl[cl.length - 1], ref = last && cl.find(x => Math.abs(at(x) - (at(last) - 7 * 864e5)) <= 3600e3);
    const byDay = Array(14).fill(null); cl.forEach(x => { const ms = at(x); if (since(ms)) byDay[Math.floor((ms - d0) / 864e5)] = x.claude; });
    tiles.push({ label: 'Claude 週の使用率', big: last ? `${last.claude}%` : '—', diff: ref ? last.claude - ref.claude : null, prevText: ref ? `先週の同じ時刻 ${ref.claude}%` : null, unit: 'pt', spark: byDay }); }
  box.textContent = '';
  box.appendChild(el('p', 'wk-cap', '今週と先週の比較（直近7日と、その前の7日）'));
  const row = el('div', 'w-tiles wk-tiles');
  tiles.forEach(t => {
    const d = el('div', 'wt wk');
    d.appendChild(el('span', 'wt-l', t.label));
    const top = el('div', 'wk-top'); top.appendChild(el('b', 'wt-v', t.big));
    if (t.diff != null) top.appendChild(el('span', 'wk-diff', t.diff > 0 ? `▲ +${t.diff.toLocaleString('ja-JP')}${t.unit}` : t.diff < 0 ? `▼ −${(-t.diff).toLocaleString('ja-JP')}${t.unit}` : `± 0${t.unit}`));
    d.appendChild(top);
    d.appendChild(el('span', 'wt-s', t.prevText || '先週の記録はまだありません'));
    const sp = weekSpark(t.spark); if (sp) d.appendChild(sp);
    d.setAttribute('aria-label', `${t.label}：今週 ${t.big}。${t.diff != null ? `先週より ${t.diff >= 0 ? '+' : '−'}${Math.abs(t.diff)}${t.unit}` : '先週の記録はまだありません'}`);
    row.appendChild(d);
  });
  box.appendChild(row);
}

/* ---------- インスタの伸びの比べ（2026-12-15） ----------
   3アカウントを、期間の最初の日＝100 にそろえた折れ線。人数の差が大きくても、伸び方を同じ目盛りで比べられる
   色は --c1・--c2・--c3 をアカウントの並び順に固定。線の右端に名前。投稿した日（投稿数が前の記録より増えた日）に点 */
let igTrendKey = '';
function renderIgTrend() {
  const fig = $('igTrend'); if (!fig) return;
  const hist = (state.insta_history || []).slice(-30);
  const key = JSON.stringify([hist, document.documentElement.className, pxW('igTrend', 0), ACCTS.map(a => a.name)]);
  if (key === igTrendKey) return; igTrendKey = key;
  fig.textContent = '';
  fig.appendChild(el('figcaption', 'cht-cap', '伸び方の比べ（最初の日＝100）'));
  if (hist.length < 2) { fig.appendChild(el('p', 'cht-empty', `2日分の記録がたまると、伸び方の線が出ます（いまは${hist.length}日分）`)); return; }
  const md = ymd => { const [, m, d] = ymd.split('-').map(Number); return `${m}/${d}`; };
  fig.appendChild(el('p', 'ig-period', `${md(hist[0].date)}〜${md(hist[hist.length - 1].date)}（${hist.length}日分）`));
  const ms = x => Date.parse(x.date + 'T12:00:00+09:00'), x0 = ms(hist[0]), x1 = ms(hist[hist.length - 1]);
  const S = ACCTS.map((a, i) => {
    const pts = hist.filter(x => x[a.k] != null), base = pts.length ? pts[0][a.k] : null;
    return { a, cls: 's' + (i + 1), base, pts: pts.map((x, j) => ({ x, v: x[a.k], idx: base ? x[a.k] / base * 100 : null, post: j > 0 && x[a.k + '_posts'] != null && pts[j - 1][a.k + '_posts'] != null && x[a.k + '_posts'] > pts[j - 1][a.k + '_posts'] })) };
  }).filter(s => s.base);
  const all = S.flatMap(s => s.pts.map(p => p.idx));
  let lo = Math.min(100, ...all), hi = Math.max(100, ...all); const pad = Math.max(1, (hi - lo) * .12); lo = Math.floor(lo - pad); hi = Math.ceil(hi + pad);
  const W = pxW('igTrend', 300), H = 150, pl = 34, pr = 74, pt = 10, pb = 22, iw = W - pl - pr, ih2 = H - pt - pb;
  const X = t => pl + (x1 === x0 ? iw : (t - x0) / (x1 - x0) * iw), Y = v => pt + ih2 - (v - lo) / (hi - lo) * ih2;
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cht-svg', role: 'img', 'aria-label': '伸び方の比べ。' + S.map(s => { const l = s.pts[s.pts.length - 1]; return `${s.a.name} ${Math.round(l.idx * 10) / 10}`; }).join('、') });
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find(k => (hi - lo) / k <= 4) || 200; // 目盛りの字は4〜5本まで
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) { const y = Y(v); sv('line', { x1: pl, x2: pl + iw, y1: y, y2: y, class: v === 100 ? 'cht-base' : 'cht-grid' }, svg); const tx = sv('text', { x: pl - 5, y: y + 4, class: 'cht-ax', 'text-anchor': 'end' }, svg); tx.textContent = v; }
  const nDays = Math.round((x1 - x0) / 864e5), every = Math.max(1, Math.ceil(nDays / Math.max(2, Math.floor(iw / 48))));
  const lastI = hist.length - 1, lastShown = lastI - (lastI % every); // 最後の日は、前の目盛りと離れているときだけ出す
  hist.forEach((x, i) => { if (i % every && !(i === lastI && lastI - lastShown >= every * .7)) return; const tx = sv('text', { x: X(ms(x)), y: H - 6, class: 'cht-ax', 'text-anchor': 'middle' }, svg); tx.textContent = md(x.date); });
  S.forEach(s => {
    sv('path', { d: s.pts.map((p, i) => `${i ? 'L' : 'M'}${X(ms(p.x)).toFixed(1)},${Y(p.idx).toFixed(1)}`).join(''), class: 'cht-line ' + s.cls }, svg);
    s.pts.forEach(p => { if (p.post) sv('circle', { cx: X(ms(p.x)), cy: Y(p.idx), r: 3.5, class: 'cht-dot ' + s.cls }, svg); });
  });
  // 線の右端の名前：近すぎるときは上下にずらす
  const ends = S.map(s => { const l = s.pts[s.pts.length - 1]; return { s, x: X(ms(l.x)), y: Y(l.idx), idx: l.idx }; }).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 13) ends[i].y = ends[i - 1].y + 13;
  ends.forEach(e => { const tx = sv('text', { x: e.x + 6, y: e.y + 4, class: 'cht-lab' }, svg); tx.textContent = `${e.s.a.name} ${Math.round(e.idx * 10) / 10}`; });
  // なぞると、その日の3アカウント
  const colW = iw / Math.max(1, hist.length - 1);
  hist.forEach(x => {
    const hit = sv('rect', { x: X(ms(x)) - colW / 2, y: pt, width: colW, height: ih2, class: 'cht-hit' }, svg);
    hoverable(hit, () => [[md(x.date), '']].concat(S.map(s => { const p = s.pts.find(q => q.x === x); return p ? [`${p.v.toLocaleString('ja-JP')}人`, `${s.a.name}（${Math.round(p.idx * 10) / 10}）${p.post ? '・投稿' : ''}`, s.cls] : [`—`, s.a.name, s.cls]; })));
  });
  fig.appendChild(svg);
  // 表：期間の増減・投稿数・1投稿あたり・いちばん伸びた日
  const tb = el('table', 'fc-table ig-table'), hd = el('tr');
  ['', '期間の増減', '期間の投稿', '1投稿あたり', 'いちばん伸びた日'].forEach(h => hd.appendChild(el('th', null, h)));
  const thead = el('thead'); thead.appendChild(hd); tb.appendChild(thead);
  const body = el('tbody'), sg = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toLocaleString('ja-JP');
  S.forEach(s => {
    const f = s.pts[0], l = s.pts[s.pts.length - 1], df = l.v - f.v;
    const pf = f.x[s.a.k + '_posts'], pl2 = l.x[s.a.k + '_posts'], dp = pf != null && pl2 != null ? pl2 - pf : null;
    let best = null; for (let i = 1; i < s.pts.length; i++) { const g = s.pts[i].v - s.pts[i - 1].v, gap = Math.round((ms(s.pts[i].x) - ms(s.pts[i - 1].x)) / 864e5); if (gap === 1 && (!best || g > best.g)) best = { g, d: s.pts[i].x.date }; }
    const r = el('tr'), nm = el('th'); nm.setAttribute('scope', 'row'); nm.appendChild(el('i', 'ct-key ' + s.cls)); nm.appendChild(document.createTextNode(s.a.name)); r.appendChild(nm);
    const cells = [`${sg(df)}人（${sg(Math.round(df / f.v * 1000) / 10)}%）`, dp == null ? '—' : `${dp}件`, dp ? `${sg(Math.round(df / dp * 10) / 10)}人` : '—', best && best.g > 0 ? `${md(best.d)} ${sg(best.g)}人` : '—'];
    const labels = ['期間の増減', '期間の投稿', '1投稿あたり', 'いちばん伸びた日'];
    cells.forEach((c, i) => { const td = el('td', null, c); td.dataset.l = labels[i]; r.appendChild(td); });
    body.appendChild(r);
  });
  tb.appendChild(body); fig.appendChild(tb);
  fig.appendChild(el('p', 'ig-foot', '点＝投稿した日（投稿数が前の記録より増えた日）。フォロワー数と投稿数は、誰でも見られるプロフィールの数'));
}

// 巡回（v12）：結果は件数だけ。拾った投稿の URL・相手の名前・本文は、吹き出しにもボードにも出さない
const patrolText = e => e.res === 'stopped' ? '制限で中止' : e.res === 'none' ? '今日は収穫なし' : e.n != null ? `ネタ ${e.n}件` : (e.label || '巡回');
function latestPatrol(k) { return (state.events || []).filter(e => e.type === 'patrol' && e.acct === k).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] || null; }
/* ---------- LINEスタンプ（v14） ----------
   セットの数（下書き・審査中・販売中）を1本の帯で。売上は月の合計だけ（できごと「スタンプ売上」のいちばん新しいもの） */
let stampKey = '';
function renderStamps() {
  const box = $('stampBox'); if (!box) return;
  const st = state.stamps || null;
  const sales = (state.events || []).filter(e => e.type === 'stamp_sales' && e.ym && e.yen != null).sort((a, b) => (b.ym + b.at).localeCompare(a.ym + a.at))[0] || null;
  const key = JSON.stringify([st, sales, nameOf('rascalulu'), jst(nowMs()).ymd]); if (key === stampKey) return; stampKey = key;
  box.textContent = '';
  const head = el('div', 'stp-head');
  head.appendChild(el('b', null, 'LINEスタンプ'));
  const old = st && st.at && nowMs() - Date.parse(st.at) > 7 * 864e5;
  if (st && st.at) { const j = jst(Date.parse(st.at)); head.appendChild(el('span', 'stp-at' + (old ? ' warn' : ''), `${j.mo}/${j.d} 取得${old ? '・古い' : ''}`)); }
  head.appendChild(el('span', 'ig-owner', `担当 ${nameOf('rascalulu')}`));
  box.appendChild(head);
  const parts = [['draft', '下書き', 's3'], ['review', '審査中', 's2'], ['sale', '販売中', 's1']];
  const total = st ? parts.reduce((n, [k]) => n + (st[k] || 0), 0) : 0;
  if (!st || parts.every(([k]) => st[k] == null)) {
    box.appendChild(el('p', 'stp-na', 'セットの数はまだありません（るるが LINEスタンプ.md に書くと出ます）'));
  } else {
    const bar = el('div', 'stp-bar'); bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', parts.map(([k, n]) => `${n}${st[k] ?? 0}セット`).join('、'));
    parts.forEach(([k, n, c]) => { const v = st[k] || 0; if (!v) return; const i = el('i', c); i.style.flexGrow = v; i.title = `${n} ${v}セット`; bar.appendChild(i); });
    if (!total) bar.appendChild(el('i', 'empty'));
    box.appendChild(bar);
    const lg = el('ul', 'stp-legend');
    parts.slice().reverse().forEach(([k, n, c]) => { const li = el('li'); li.appendChild(el('i', c)); li.appendChild(el('span', null, n)); li.appendChild(el('b', null, `${st[k] ?? '—'}`)); lg.appendChild(li); });
    box.appendChild(lg);
  }
  const sl = el('p', 'stp-sales');
  if (sales) { const [y, m] = sales.ym.split('-').map(Number); sl.appendChild(el('span', null, `${y !== jst(nowMs()).y ? y + '年' : ''}${m}月の売上`)); sl.appendChild(el('b', null, `${fmtNum(sales.yen)}円`)); }
  else sl.appendChild(el('span', null, '月の売上はまだありません'));
  box.appendChild(sl);
}
let instaKey = '';
function renderInsta() {
  const ul = $('insta'); if (!ul) return;
  const ig = state.insta || null, acc = (ig && ig.accounts) || {};
  const hist = (state.insta_history || []).slice(-30);
  // 節目の印：その週（7日以内）にできごと.md に「節目」があったアカウント
  const marks = {};
  (state.events || []).forEach(e => { if (e.type === 'milestone' && e.acct && e.at && daysAgo(jst(Date.parse(e.at)).ymd) <= 7) marks[e.acct] = e.label || '節目'; });
  const stale = ig && ig.date ? daysAgo(ig.date) > INSTA_STALE_DAYS : false;
  const key = JSON.stringify([ig, hist, marks, stale, ACCTS.map(a => nameOf(a.owner)), ACCTS.map(a => latestPatrol(a.k))]);
  if (key === instaKey) return; instaKey = key;
  const note = $('instaNote');
  const anyNum = ACCTS.some(a => acc[a.k] && acc[a.k].followers != null);
  note.textContent = !ig || !anyNum ? '未取得' : !ig.date ? '取得日不明' : `${mdOf(ig.date)} 取得${stale ? '・古い' : ''}`;
  note.className = !ig || !anyNum || !ig.date || stale ? 'warn' : '';
  $('instaCard').classList.toggle('stale', !!stale || (ig && !ig.date));
  const max = Math.max(1, ...ACCTS.map(a => (acc[a.k] && acc[a.k].followers) || 0));
  ul.textContent = '';
  ACCTS.forEach(a => {
    const v = acc[a.k] || {}, has = v.followers != null;
    const li = el('li', 'ig' + (has ? '' : ' none') + (marks[a.k] ? ' mark' : '')); li.dataset.acct = a.k;
    const head = el('div', 'ig-head');
    const nm = el('span', 'ig-name', a.name);
    head.appendChild(nm);
    // アカウントを押すと、インスタのプロフィールを新しいタブで開く（2026-12-15 たくみ「インスタをリンクさせよう」。どれも公開のアカウント）
    if (a.handle) {
      const ln = el('a', 'ig-handle ig-link', a.handle);
      ln.href = `https://www.instagram.com/${encodeURIComponent(a.handle.replace(/^@/, ''))}/`;
      ln.target = '_blank'; ln.rel = 'noopener noreferrer';
      ln.setAttribute('aria-label', `${a.name}のインスタグラム（${a.handle}）を新しいタブで開く`);
      ln.appendChild(el('span', 'ig-ext', '↗')); ln.lastChild.setAttribute('aria-hidden', 'true');
      head.appendChild(ln);
    }
    head.appendChild(el('span', 'ig-owner', `担当 ${nameOf(a.owner)}`));
    li.appendChild(head);
    // 数がまだないアカウントは1行だけ（空の棒や「—」を並べず、未取得とだけ出す）
    if (!has && v.posts == null && !v.last) {
      head.appendChild(el('span', 'ig-na', '未取得'));
      li.setAttribute('aria-label', `${a.name}：未取得`);
      ul.appendChild(li); return;
    }
    const row = el('div', 'ig-row');
    const num = el('span', 'ig-num'); num.appendChild(el('b', null, has ? fmtNum(v.followers) : '未取得')); if (has) num.appendChild(el('small', null, 'フォロワー'));
    row.appendChild(num);
    const bar = el('span', 'ig-bar'); const fill = el('i'); fill.style.width = has ? `${Math.max(3, Math.round(v.followers / max * 100))}%` : '0%'; bar.appendChild(fill); row.appendChild(bar);
    const sp = sparkSvg(hist.map(h => h[a.k] ?? null)); if (sp) row.appendChild(sp);
    li.appendChild(row);
    const meta = el('div', 'ig-meta');
    meta.appendChild(el('span', null, `投稿 ${v.posts != null ? fmtNum(v.posts) : '—'}`));
    const ago = v.last ? daysAgo(v.last) : null;
    const lastEl = el('span', ago != null && ago >= 7 ? 'ig-late' : null, `直近の投稿 ${v.last ? (ago === 0 ? '今日' : ago + '日前') : '—'}`); meta.appendChild(lastEl);
    // 伸び（2026-12-15）：7日前（なければ記録のいちばん古い日）と比べた増減。比べる記録がない日は出さない
    const gr = growthOf(a.k);
    if (gr) {
      const g = el('div', 'ig-grow');
      const sign = n => (n > 0 ? '+' : n < 0 ? '−' : '±') + fmtNum(Math.abs(n));
      g.appendChild(el('span', 'ig-g ' + (gr.df > 0 ? 'up' : gr.df < 0 ? 'down' : ''), `${gr.days}日で ${sign(gr.df)}人${gr.base ? ` ${gr.df >= 0 ? '+' : '−'}${Math.abs(Math.round(gr.df / gr.base * 1000) / 10)}%` : ''}`));
      if (gr.dp != null) g.appendChild(el('span', 'ig-g', `投稿 ${gr.days}日で ${gr.dp}件`));
      if (gr.perPost != null) g.appendChild(el('span', 'ig-g', `1投稿あたり ${sign(Math.round(gr.perPost))}人`));
      li.appendChild(g);
    }
    if (marks[a.k]) meta.appendChild(el('span', 'ig-mark', `🎉 ${short(marks[a.k], 14)}`));
    // 巡回の結果（v12）：いちばん新しい巡回の件数と日付（古い件数を今日のように見せない）
    { const pe = latestPatrol(a.k); if (pe) { const j = jst(Date.parse(pe.at)), today = j.ymd === jst(nowMs()).ymd; meta.appendChild(el('span', 'ig-patrol' + (pe.res === 'stopped' ? ' warn' : ''), `巡回 ${today ? '今日' : `${j.mo}/${j.d}`} ${patrolText(pe)}`)); } }
    li.appendChild(meta);
    li.setAttribute('aria-label', `${a.soon ? a.name + '（準備中）' : a.name}：${has ? `フォロワー${fmtNum(v.followers)}人` : '未取得'}、投稿${v.posts != null ? fmtNum(v.posts) + '件' : 'は未取得'}、直近の投稿${v.last ? mdOf(v.last) : 'は未取得'}。担当は${nameOf(a.owner)}`);
    ul.appendChild(li);
  });
}
// 投稿・伸びた・節目のとき、そのアカウントの行を光らせる
function flashInsta(k) {
  flashCard('insta');
  const li = k && document.querySelector(`.ig[data-acct="${k}"]`); if (!li || reduceMotion) return;
  li.classList.remove('hit'); void li.offsetWidth; li.classList.add('hit');
}

/* ---------- DOM ---------- */
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// 「A→B」のような作業名を、→ の後ろでだけ折り返す（「下書／き」のように言葉の途中で切れないように）。長すぎる区切りはふつうに折り返す
function phraseFrag(text) {
  const f = document.createDocumentFragment();
  const segs = String(text).split(/(?<=→)/);
  segs.forEach((seg, i) => { if (i) f.appendChild(document.createTextNode('\u200b')); if (segs.length > 1 && seg.length <= 14) f.appendChild(el('span', 'nw', seg)); else f.appendChild(phrased(seg)); });
  return f;
}
const clockText = t => `${pad2(t.h)}:${pad2(t.mi)}`;
function setSync(level, text) { $('syncDot').className = 'dot ' + level; $('sync').textContent = text; }

function applyLight(t) {
  const dark = isDark(t);
  const root = document.documentElement;
  root.classList.toggle('is-day', !dark);
  root.classList.toggle('is-night', dark);
  const sw = $('modeSw'); if (!sw) return;
  sw.querySelectorAll('button[data-m]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === lightMode)));
  let now;
  if (lightMode === 'auto') { const n = nextAutoSwitch(t); now = `自動・いま${dark ? '夜' : '朝'}｜次は${n.at}に${n.to}`; }
  else now = `${lightMode === 'day' ? '朝' : '夜'}モード（手動・次に開いても${lightMode === 'day' ? '朝' : '夜'}のまま）`;
  const mn = $('modeNow'); if (mn) mn.textContent = ''; sw.title = now;
}
function setLight(m) {
  if (m === lightMode) return;
  lightMode = m;
  try { localStorage.setItem('office-light', lightMode); } catch (e) { /* 保存できなくても動く */ }
  manualClock = null; lastTickMin = Math.floor(sceneT(jst(nowMs())).min); // 場面の時刻が飛ぶので、そのあいだの出来事は起こさない
  chatQuietUntil = performance.now() + 25000; // 切り替えでみんなが一斉に出社・退社するので、そのあいさつはチャットに流さない（本物の記録を押し流さないように）
  bgKey = ''; applyLight(jst(nowMs())); renderHeader(jst(nowMs()));
  toast(lightMode === 'auto' ? '時刻に合わせて、朝と夜を自動で切り替えます' : lightMode === 'day' ? '朝モード：みんなが出社してきます（この端末に保存。「自動」で戻せます）' : '夜モード：退社の時間です（この端末に保存。「自動」で戻せます）');
}
function renderHeader(t) {
  applyLight(t);
  $('clock').textContent = clockText(t);
  $('date').textContent = `${t.mo}月${t.d}日（${WD[t.wd]}）`;
  const w = WEATHER_JA[weatherKey()];
  const wOn = !!w; // 取得できない間は、地名ごと出さない
  $('weather').hidden = !wOn; $('weatherSep').hidden = !wOn;
  if (wOn) $('weather').textContent = `${(state.weather && state.weather.area) || '福岡'}・${w}`;
  const st = sceneT(t);
  const sp = specialOf(st);
  $('greet').textContent = `${greetingOf(st)}、代表！${sp && st.min < sp.end ? `　${sp.icon} ${fmtHM(sp.start)}〜${sp.title}` : ''}`;
  $('phase').textContent = sp && st.min >= sp.start && st.min < sp.end ? `${sp.icon} ${sp.title}` : phaseOf(st);
}

// 朝刊：上の細い欄には日付と1本目の見出しだけ。押すと新聞らしい窓（モーダル）で全部読める
function paperSections() {
  const np = state.newspaper || {}, hs = np.headlines || [];
  return np.sections && np.sections.length ? np.sections : (hs.length ? [{ name: 'トップ', items: hs, notes: [] }] : []);
}
function renderPaper() {
  const t = jst(nowMs());
  const np = state.newspaper || {};
  const secs = paperSections();
  const n = secs.reduce((k, x) => k + x.items.length, 0);
  let label = '';
  if (np.sample) label = '見本';
  else if (np.date) { const [, m, d] = np.date.split('-').map(Number); label = np.date === t.ymd ? '今日' : `${m}/${d}`; }
  $('paperDate').textContent = label;
  // 細い欄に見出しを並べる（各欄の1本目から順に。入りきらない見出しは丸ごと隠し、途中で切らない）（v11：空白を埋める）
  const pf = $('paperFirst'); pf.textContent = '';
  const heads = [];
  secs.forEach(x => { if (x.items[0]) heads.push(x.items[0]); });
  secs.forEach(x => x.items.slice(1).forEach(h => heads.push(h)));
  if (!heads.length) pf.appendChild(el('span', 'pf', '朝刊は毎朝8:00に届きます'));
  heads.slice(0, 6).forEach((h, i) => pf.appendChild(el('span', 'pf' + (i ? '' : ' lead'), dispName(h))));
  $('paperCount').textContent = np.sample ? '本物は毎朝8:00' : n ? `全${n}本` : '';
  $('paperOpen').setAttribute('aria-label', np.sample ? '朝刊（見本）を開いて読む。本物は毎朝8:00に届きます' : '朝刊を開いて読む');
  if ($('paperModal').open) fillPaperModal();
}
// 読める号の一覧（古い順）。過去の号＋いまの号。見本は最後に置く
function paperIssues() {
  const list = (state.newspaper_archive || []).map(x => ({ date: x.date, sections: x.sections, weather: x.weather }));
  const np = state.newspaper || {}, secs = paperSections();
  if (secs.length || !list.length) {
    const cur = { date: np.date || '', sections: secs, weather: weatherKey(), sample: !!np.sample, current: true };
    const i = cur.sample ? -1 : list.findIndex(x => x.date === cur.date);
    if (i >= 0) list[i] = cur; else list.push(cur);
  }
  return list;
}
let paperIdx = -1; // 読んでいる号（-1＝いちばん新しい号）
function fillPaperModal() {
  const issues = paperIssues();
  if (paperIdx < 0 || paperIdx >= issues.length) paperIdx = issues.length - 1;
  const np = issues[paperIdx] || { date: '', sections: [] }, secs = np.sections;
  let dateText = '日付なし';
  if (np.date) { const [y, m, d] = np.date.split('-').map(Number); dateText = `${y}年${m}月${d}日（${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`; }
  const wk = String(np.weather || '').toLowerCase(), w = WEATHER_JA[wk === 'clear' ? 'sunny' : wk];
  const meta = $('npMeta'); meta.textContent = '';
  [dateText, np.sample ? '見本' : '', w ? `${(state.weather && state.weather.area) || '福岡'}・${w}` : '', '発行：Muse', `配達：${nameOf('rascalulu')}`].filter(Boolean).forEach(x => meta.appendChild(el('span', null, x)));
  // 前の号・次の号
  const nav = $('npNav');
  if (nav) {
    nav.textContent = '';
    const md = x => { const [, m, d] = x.date.split('-').map(Number); return `${m}/${d}`; };
    const prev = issues[paperIdx - 1], next = issues[paperIdx + 1];
    const btn = (label, step, target) => { const b = el('button', 'np-navb', label); b.type = 'button'; b.disabled = !target; b.setAttribute('aria-label', target ? `${step < 0 ? '前' : '次'}の号、${md(target)}を読む` : `${step < 0 ? '前' : '次'}の号はありません`); b.onclick = () => { paperIdx += step; fillPaperModal(); $('npBody').scrollTop = 0; }; return b; };
    if (issues.length > 1) {
      nav.appendChild(btn(prev ? `◀ 前の号（${md(prev)}）` : '◀ 前の号', -1, prev));
      nav.appendChild(el('span', 'np-navc', `${paperIdx + 1} / ${issues.length}号`));
      nav.appendChild(btn(next ? `次の号（${md(next)}）▶` : '次の号 ▶', 1, next));
    } else nav.appendChild(el('span', 'np-navc', '前の号は本物が届くと読めます'));
  }
  const body = $('npBody'); body.textContent = '';
  if (!secs.length) { body.appendChild(el('p', 'np-empty', '朝刊は毎朝8:00に届きます。まだ今日の朝刊はありません')); }
  secs.forEach((sec, si) => {
    const col = el('section', 'np-sec' + (si === 0 ? ' lead' : ''));
    col.appendChild(el('h3', 'np-sec-name', dispName(sec.name)));
    sec.items.forEach((h, i) => {
      const art = el('div', 'np-art' + (si === 0 && i === 0 ? ' np-first' : ''));
      art.appendChild(el('h4', 'np-head', dispName(h)));
      const note = (sec.notes || [])[i];
      if (note) art.appendChild(el('p', 'np-note', dispName(note)));
      col.appendChild(art);
    });
    body.appendChild(col);
  });
  $('npFoot').textContent = `毎朝8:00、${nameOf('rascalulu')}が玄関で受け取り、${nameOf('minitaku')}が掲示板に貼ります`;
}
let paperOpener = null;
// 朝刊を開くモーション（2026-12-15 3Dで作り直し。たくみ「新聞の挙動がおかしい。3Dで作り込みして」）
//  動きは paper3d.js（three.js の本物の紙）。紙面はダイアログの中身をその場で描き写すので、開ききった所で本物の紙面にすっと入れ替わる
//  WebGL が使えない・読み込めないときや、動きを減らす設定のときは、動きなしで開く
let paper3d = null, paperAnim = null;
const loadPaper3d = () => (paper3d ||= import('./paper3d.js').catch(e => { paper3d = null; throw e; }));
function npEnd(d) { if (paperAnim) { paperAnim.cancel(); paperAnim.cleanup && paperAnim.cleanup(); paperAnim = null; } d.classList.remove('np3d', 'closing'); }
async function openPaper(opts = {}) {
  paperIdx = -1; fillPaperModal(); paperOpener = document.activeElement; const d = $('paperModal'); if (d.open) return;
  npEnd(d);
  if (reduceMotion && opts.at == null) { d.showModal(); return; }
  d.classList.add('np3d'); d.showModal(); // 紙面は見えないまま置いて（位置と中身を測るため）、3Dの紙で開く
  try {
    const m = await loadPaper3d();
    if (!d.open) return;
    paperAnim = m.play(d, 'open', { at: opts.at });
    if (opts.at != null) return;
    const ok = await paperAnim.done;
    if (!ok) return;
  } catch (e) { console.warn('朝刊の3D：動きなしで開きます', e && e.message); }
  const a = paperAnim; paperAnim = null; d.classList.remove('np3d');
  if (a) setTimeout(() => a.cleanup(), 60); // 本物の紙面が出てから、3Dの紙を片づける
}
async function closePaper() {
  const d = $('paperModal'); if (!d.open || d.classList.contains('closing')) return;
  npEnd(d);
  if (reduceMotion) { d.close(); return; }
  d.classList.add('closing');
  try {
    const sc = d.querySelector(':scope > .np .np-body'); if (sc) sc.scrollTop = 0; // 題字の面を見せてたたむ
    const m = await loadPaper3d();
    paperAnim = m.play(d, 'close'); d.classList.add('np3d');
    await paperAnim.done;
  } catch (e) { /* そのまま閉じる */ }
  if (paperAnim) { paperAnim.cleanup(); paperAnim = null; }
  d.classList.remove('np3d', 'closing'); d.close();
}
$('paperOpen').addEventListener('pointerenter', () => { loadPaper3d().catch(() => {}); }, { once: true }); // 押す前に読み込んでおく
setTimeout(() => { if (!reduceMotion) loadPaper3d().catch(() => {}); }, 8000);
// 確認用：?npframe=ミリ秒 で、その時点の形で止める（開く動きは全部で約1.4秒）
{ const f = new URLSearchParams(location.search).get('npframe'); if (f != null) setTimeout(() => openPaper({ at: +f }), 2500); }
// 確認用：?nptest で、開く→読める→閉じる を通しで試し、結果を <pre id="npTest"> に書く
if (new URLSearchParams(location.search).has('nptest')) setTimeout(async () => {
  const d = $('paperModal'), st = () => `open=${d.open} cls=${d.className} np-op=${getComputedStyle(d.querySelector(':scope > .np')).opacity} stage=${d.querySelectorAll('.np3d-stage').length}`;
  const log = []; const t0 = performance.now(); await openPaper(); log.push(`開いた後(${Math.round(performance.now() - t0)}ms) ${st()}`);
  await new Promise(r => setTimeout(r, 300)); log.push(`少し後 ${st()}`);
  const t1 = performance.now(); await closePaper(); log.push(`閉じた後(${Math.round(performance.now() - t1)}ms) ${st()}`);
  openPaper(); await new Promise(r => setTimeout(r, 200)); await closePaper(); log.push(`開く途中で閉じた ${st()}`);
  const pre = document.createElement('pre'); pre.id = 'npTest'; pre.textContent = 'NPTEST\n' + log.join('\n') + '\nNPTEST-END'; document.body.appendChild(pre);
}, 3000);
$('paperOpen').addEventListener('click', openPaper);
$('modeSw').querySelectorAll('button[data-m]').forEach(b => b.addEventListener('click', () => setLight(b.dataset.m)));
$('npClose').addEventListener('click', closePaper);
$('paperModal').addEventListener('cancel', e => { e.preventDefault(); closePaper(); }); // Esc でも折りたたんで閉じる
$('paperModal').addEventListener('click', e => { if (e.target === $('paperModal')) closePaper(); }); // 窓の外を押しても閉じる
$('paperModal').addEventListener('close', () => { if (paperOpener && paperOpener.focus) paperOpener.focus(); });
function flashPaper() {
  const p = $('paper');
  p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash');
}

// 丸いアイコンに入れる顔の範囲（絵の中の x, y, 一辺。絵の幅・高さ）（v12：見切れをなくす。7人とも拡大して確かめた）
//  前はどの絵も高さ58pxにそろえていたため、絵の縦横の違いで顔が枠から外れていた
const FACE = { chappy: [0, -3, 42, 42, 63], chibishiba: [1, -2, 45, 47, 81], claude: [0, -6, 45, 45, 54], gemini: [12, -2, 54, 71, 73], minitaku: [-3, -3, 41, 35, 80], obsidian: [-4, 2, 46, 38, 69], rascalulu: [6, -3, 51, 63, 72] };
function avatar(id) {
  const c = castOf(id); const box = el('span', 'ava');
  if (c) {
    const im = el('img'); im.src = ICONS[c.id] || `assets/sprites/${c.id}.png`; im.alt = '';
    if (ICONS[c.id]) box.classList.add('custom');
    else if (FACE[c.id]) { const [x, y, sz, w] = FACE[c.id]; box.classList.add('fit'); im.style.width = `${w / sz * 100}%`; im.style.left = `${-x / sz * 100}%`; im.style.top = `${-y / sz * 100}%`; }
    box.appendChild(im);
  }
  return box;
}
const nameOf = who => (castOf(who) || {}).name || String(who || '');
// 表示する文の中のキャラ名を、設定画面の名前にそろえる（Rascalulu／ラスカるる などの混在をなくす）
// 置き換えるのはキャラだけの名前。Claude・Gemini・Obsidian は製品名でもあるので、文の中では {claude} のように書いたときだけ置き換える
const ORIG_NAMES = [['rascalulu', 'ラスカるる'], ['minitaku', 'ミニたく'], ['chibishiba', 'ちびしば'], ['obsidian', 'Obsidianくん'], ['chappy', 'チャッピー'], ['gemini', 'ジェミたん']];
function dispName(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/\{(rascalulu|minitaku|chibishiba|claude|obsidian|chappy|gemini)\}/g, (_, id) => nameOf(id));
  for (const [id, orig] of ORIG_NAMES) { const now = nameOf(id); if (now && now !== orig && s.includes(orig)) s = s.split(orig).join(now); }
  return s;
}
function fmtTime(iso) {
  const ms = Date.parse(iso); if (!isFinite(ms)) return '';
  const t = jst(ms), today = jst(nowMs());
  return t.ymd === today.ymd ? clockText(t) : `${t.mo}/${t.d} ${clockText(t)}`;
}
// チャットの見せ方（2026-12-15 たくみ「今のモードと本当に動いたモードの二種類」）
//  様子＝これまでどおり（オフィスの中の会話もまじる）／記録＝るるとClaudeが実際に書いた・動いたことだけ（作った言い回しは使わない）
let chatMode = 'scene';
try { if (localStorage.getItem('office.chatmode') === 'real') chatMode = 'real'; } catch (_) {}
{ const cm = new URLSearchParams(location.search).get('chatmode'); if (cm === 'real' || cm === 'scene') chatMode = cm; } // 確認用：?chatmode=real
function setChatMode(m) {
  chatMode = m === 'real' ? 'real' : 'scene';
  try { localStorage.setItem('office.chatmode', chatMode); } catch (_) {}
  $('chatMode').querySelectorAll('button[data-cm]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cm === chatMode)));
  $('chatModeNote').textContent = chatMode === 'real' ? 'るるとClaudeが実際に書いた・動いたことだけ' : 'オフィスの中の会話もまじります';
  $('chatCard').classList.toggle('real-mode', chatMode === 'real');
  renderChat.stick = true; renderChat();
}
// 出来事を、作った言い回しなしで短く書く（題名は公開用に伏せたものだけ）
function factOf(e) {
  const l = e.label ? dispName(String(e.label)) : '', c = l ? `：${l}` : '', ac = acctOf(e.acct);
  switch (e.type) {
    case 'moc': return { who: 'obsidian', text: `依頼書が届いた${c}` };
    case 'start': return { who: 'claude', text: `依頼書に着手${c}` };
    case 'done': return { who: 'claude', text: `依頼書を完了${c}${e.missed ? '（着手の記録なし）' : ''}` };
    case 'work': return { who: e.who || 'rascalulu', text: `作業${c}` };
    case 'work_done': return { who: e.who || 'rascalulu', text: `作業完了${c}` };
    case 'work_fail': return { who: e.who || 'rascalulu', text: `作業失敗${c}` };
    case 'stamp_new': return { who: 'rascalulu', text: `LINEスタンプ 新しいセット${c}` };
    case 'stamp_ok': return { who: 'rascalulu', text: `LINEスタンプ 審査通過${c}` };
    case 'stamp_sales': return { who: 'rascalulu', text: `LINEスタンプ ${e.ym ? Number(e.ym.slice(5)) + '月の' : ''}売上：${e.yen != null ? fmtNum(e.yen) + '円' : l}` };
    case 'patrol': return { who: ac ? ac.owner : 'rascalulu', text: `${ac ? `【${ac.name}】` : ''}巡回：${patrolText(e)}` };
    case 'research': return { who: e.who || 'gemini', text: `調査${c}` };
    case 'consult': return { who: e.who || 'minitaku', text: `相談${c}` };
    case 'newspaper': return { who: 'rascalulu', text: `朝刊を発行${c}` };
    case 'post': return { who: ac ? ac.owner : 'minitaku', text: `${ac ? `【${ac.name}】` : ''}投稿${c}` };
    case 'boost': return { who: ac ? ac.owner : 'rascalulu', text: `${ac ? `【${ac.name}】` : ''}投稿が伸びた${c}` };
    case 'milestone': return { who: ac ? ac.owner : 'rascalulu', text: `${ac ? `【${ac.name}】` : ''}節目${c}` };
    case 'dm': return { who: 'rascalulu', text: 'お手紙が届いた（中身は出しません）' };
    default: { const t = e.text || l; return t ? { who: e.who || 'rascalulu', text: dispName(t) } : null; }
  }
}
$('chatMode').querySelectorAll('button[data-cm]').forEach(b => b.addEventListener('click', () => setChatMode(b.dataset.cm)));
queueMicrotask(() => setChatMode(chatMode)); // 下の関数が全部読み込まれてから
function realItems() {
  const items = [];
  (state.chat || []).filter(m => m.src === 'file').forEach(m => items.push({ at: m.at, who: m.who, to: m.to, text: m.text, real: true }));
  (state.events || []).forEach(e => { const f = e.at && factOf(e); if (f) items.push({ at: e.at, who: f.who, text: f.text, real: true }); });
  const nl = state.links && state.links.newspaper;
  if (nl && !(state.events || []).some(e => e.type === 'newspaper')) items.push({ at: nl, who: 'rascalulu', text: '朝刊が届いた', real: true });
  return items;
}
function renderChat() {
  const items = [];
  if (chatMode === 'real') items.push(...realItems()); else {
  state.chat.forEach(m => items.push({ at: m.at, who: m.who, to: m.to, text: m.text, real: true }));
  const used = new Set();
  state.events.slice().sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).forEach(e => chatFromEvent(e, used).forEach((m, i) => items.push({ at: e.at, who: m.who, to: m.to, text: m.text, k: i, real: true })));
  pastTimeline().forEach(m => items.push(m));
  localChat.forEach(m => items.push(m));
  }
  items.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.k || 0) - (b.k || 0));
  const ol = $('chat');
  // いちばん下を見ている間は、新しい行が来たら下へついていく（上へ戻して読んでいるときは動かさない）
  if (!ol._bound) { ol._bound = true; ol.addEventListener('scroll', () => { renderChat.stick = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 40; }, { passive: true }); }
  const atBottom = renderChat.stick !== false;
  ol.textContent = '';
  const shown = items.slice(-40);
  if (!shown.length) ol.appendChild(el('li', 'empty', chatMode === 'real' ? 'まだ記録はありません' : 'まだ会話はありません'));
  shown.forEach(m => {
    const li = el('li', 'msg');
    li.appendChild(avatar(m.who));
    const body = el('div');
    const head = el('div', 'msg-head');
    head.appendChild(el('span', 'msg-who', nameOf(m.who)));
    if (m.to) head.appendChild(el('span', 'msg-to', `→ ${nameOf(m.to)}`));
    if (m.real && chatMode !== 'real') head.appendChild(el('span', 'msg-tag real', '📝記録'));
    if (remoteAt(m.who, m.at)) head.appendChild(el('span', 'msg-tag', 'リモート'));
    head.appendChild(el('span', 'msg-time', fmtTime(m.at)));
    body.appendChild(head);
    if (m.real && chatMode !== 'real') li.classList.add('real');
    body.appendChild(phraseNode(dispName(m.text).slice(0, 140)));
    li.appendChild(body);
    ol.appendChild(li);
  });
  if (atBottom || !renderChat.done) { chatToBottom(); renderChat.stick = true; renderChat.done = true; }
  // 窓の大きさが変わったとき（日報が出る・画面を回す）も、いちばん下を見ていたら下へついていく
  if (!ol._ro && window.ResizeObserver) { ol._ro = new ResizeObserver(() => { if (renderChat.stick !== false) chatToBottom(); }); ol._ro.observe(ol); }
}
// いちばん下（最新）へ。描いた直後と、絵や文字の大きさが決まったあとにもう一度
function chatToBottom() {
  const ol = $('chat'); const go = () => { ol.scrollTop = ol.scrollHeight; };
  go(); requestAnimationFrame(go); setTimeout(go, 400);
}
// その時刻に、そのキャラがオフィスにいない（退社後・出社前）なら、話していることはリモート
// 文を言葉のまとまり（文節）に分けて、まとまりの間だけで折り返す（チャット・ルーティン欄・タスク欄の説明文）
// Intl.Segmenter で語に分け、助詞・記号・漢字の続き・カタカナの続きを前の語につなぐ。分け目は必ず語の切れ目なので、語の途中では折れない
// Intl.Segmenter がないブラウザは CSS の word-break:auto-phrase に任せる
const SEG = window.Intl && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;
function phraseChunks(text) {
  const parts = []; let cur = '';
  for (const { segment, isWordLike } of SEG.segment(text)) {
    const open = /^[「『（(【［\[]/.test(segment);
    const attach = !open && (!isWordLike || /^[ぁ-ゟ]{1,3}$/.test(segment) || /^[ー、。！？!?」』）)】］\]…・＝]/.test(segment)
      || (/^[一-鿿々]/.test(segment) && (/[一-鿿々\d０-９]$/.test(cur) || /^[おご]$/.test(cur)))   // 漢字の続き（依頼＋書）・数字＋助数詞（5＋件）・お＋仕事
      || (/^[゠-ヿー]+$/.test(segment) && /[゠-ヿー]$/.test(cur))
      || (/^\d/.test(segment) && /\d$/.test(cur)));
    // 長くなったまとまりは、次の語の切れ目で分ける（ただし「ます」「せん」などの前では分けない）
    const long = cur.length >= 8 && isWordLike && !/^[ぁ-ゖ]$/.test(segment) && !/^(せん|ます|です|ない|まし|でし|たい)/.test(segment);
    if (cur && (!attach || long) && !/[「『（(【［\[]$/.test(cur)) { parts.push(cur); cur = ''; }
    cur += segment;
  }
  if (cur) parts.push(cur);
  return parts;
}
function phrased(text) {
  const f = document.createDocumentFragment(); text = String(text);
  if (!SEG) { f.appendChild(document.createTextNode(text)); return f; }
  phraseChunks(text).forEach((p, i) => {
    if (i) f.appendChild(document.createElement('wbr'));
    if (p.length > 14) { f.appendChild(document.createTextNode(p)); return; } // 長すぎる塊は、ふつうに折り返す
    const sp = document.createElement('span'); sp.className = 'ph'; sp.textContent = p; f.appendChild(sp);
  });
  return f;
}
// 中身を文節で折り返す要素を作る（el と同じ形）
const elP = (tag, cls, text) => { const e = el(tag, cls); e.appendChild(phrased(text)); return e; };
function phraseNode(text) { return elP('div', 'msg-text', text); }
function remoteAt(who, iso) {
  const c = castOf(who), ms = Date.parse(iso); if (!c || !isFinite(ms)) return false;
  try { return !desired(c, jst(ms)).visible; } catch (e) { return false; }
}
function addLocalChat(who, text, to, live) {
  const last = localChat.slice(-6);
  if (last.some(m => m.who === who && m.text === text)) return;
  localChat.push({ at: new Date(nowMs()).toISOString(), who, to, text, demo: !!demo, live: !!live });
  if (localChat.length > 40) localChat.shift();
  renderChat();
}
// ページを開いた時刻（これより前の決まった出来事は、AIチャットにさかのぼって出す）
const CHAT_SINCE = nowMs();
// 過ぎた24時間の、決まった時刻の出来事（朝刊・会議・お昼・おやつ・小さな事件・イベント・ルーティン・投稿・日報）
// 毎回同じ言葉になるように、日付で言葉を選ぶ。開いたあとの出来事は、そのときの会話がそのまま入る
let pastKey = '', pastCache = [];
function pastTimeline() {
  if (demo || !state.routines) return [];
  const key = String(Math.floor(CHAT_SINCE / 60000)) + '|' + JSON.stringify(routinesOverride || state.routines).length + '|' + state.posts.length + '|' + (state.events || []).length;
  if (key === pastKey) return pastCache;
  const out = [], from = CHAT_SINCE - 24 * 3600 * 1000;
  for (const back of [1, 0]) {
    const t = jst(CHAT_SINCE - back * 86400000), ymd = t.ymd;
    const at = m => Date.parse(`${ymd}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m) % 60).padStart(2, '0')}:00+09:00`);
    const P = (k, arr) => pickBy(ymd + k, arr);
    const tAt = m => Object.assign({}, t, { min: m, h: Math.floor(m / 60), mi: m % 60 });
    const L = [];
    const add = (m, who, text, to) => { const ms = at(m); if (ms > from && ms < CHAT_SINCE) L.push({ at: new Date(ms).toISOString(), who, to, text, past: true }); };
    add(hm(7, 55), 'minitaku', P('m1', ['おはよう！今日も押していこう', 'おはよう。ネタはもう温めてある']));
    add(hm(8, 1), 'rascalulu', P('n1', ['朝刊来たよ。{minitaku}に渡すね', '刷りたて、受け取った！']), 'minitaku');
    add(hm(8, 2), 'minitaku', P('n2', ['受け取った。貼ってくる', 'ありがとう、掲示板に貼るね']), 'rascalulu');
    add(hm(8, 4), 'minitaku', P('n3', ['朝刊、貼ったよ。読んでね', '今日の朝刊、掲示板にあります']));
    add(hm(9, 0), 'claude', P('c1', ['お仕事開始。静かに燃えてる', 'さて、今日の山を登ろう']));
    add(hm(10, 0), 'chibishiba', P('mt', linesFor('meeting', 'chibishiba')));
    add(hm(12, 0), 'minitaku', P('l1', linesFor('lunch', 'minitaku')));
    add(hm(15, 0), 'chappy', P('s1', linesFor('snack', 'chappy')));
    add(hm(18, 0), 'obsidian', P('o1', ['今日の記録、棚にしまうね', '今日のぶん、索引つけて保管']));
    const sp = specialOf(t);
    if (sp && sp.open && sp.host) add(sp.start, sp.host, `${sp.icon} ${sp.open}`);
    const inc = incidentOf(t);
    add(inc.at, (inc.need || ['rascalulu'])[0], `${inc.icon} 今日の小さな事件：${inc.title}`);
    for (const { p, m } of todaysPosts(t)) add(m, 'minitaku', `${[p.account, p.format].filter(Boolean).join(' ')}、投稿の時間。ボタンは任せて`);
    const R = routinesOverride || state.routines || {};
    [...(R.daily || []), ...(R.weekly || []).filter(r => String(r.weekday || '').startsWith(WD[t.wd])), ...(R.monthly || []).filter(r => r.day === t.d)].forEach(r => {
      const m = parseHM(r.time); if (m == null || r.every === 'hour') return;
      if (!desired(BY.rascalulu, tAt(m)).visible) return;
      add(m, 'rascalulu', `${museKind(r.text).icon} ${r.text}、${pickBy(ymd + r.text, ['いま取りかかってるよ', 'はじめたよ。終わったら知らせるね', 'スタート。静かに進めてる'])}`);
    });
    if (at(hm(22, 0)) > from && at(hm(22, 0)) < CHAT_SINCE) { const n = dailyCounts(tAt(hm(22, 0))); add(hm(22, 0), 'rascalulu', `今日の日報：投稿${n.post}本・完了${n.done}件・相談${n.consult}回・調査${n.research}回。おつかれさま！`); }
    out.push(...L);
  }
  pastKey = key; pastCache = out;
  return out;
}

const TASK_STATUS = { todo: '未着手', doing: '作業中', done: '完了', '未着手': '未着手', '作業中': '作業中', '完了': '完了' };
function renderTasks() {
  if (window.officeTasks && window.officeTasks.enabled) return window.officeTasks.render(); // Supabase のタスク（tasks.js）
  const ul = $('tasks'); ul.textContent = '';
  if (!state.tasks.length) { ul.appendChild(el('li', 'empty', 'いまはタスクがありません')); return; }
  state.tasks.forEach(tk => {
    const st = TASK_STATUS[tk.status] || '未着手';
    const li = el('li', 'task' + (st === '完了' ? ' done' : ''));
    li.appendChild(el('span', 'check', st === '完了' ? '✓' : ''));
    li.appendChild(elP('span', 'task-title', tk.title));
    if (tk.who) li.appendChild(el('span', 'chip', nameOf(tk.who)));
    if (st === '作業中') li.appendChild(el('span', 'chip doing', '作業中'));
    ul.appendChild(li);
  });
}
function nextPostTime(p, t) {
  const m = parseHM(p.time);
  if (p.date) { const ms = Date.parse(`${p.date}T${p.time || '00:00'}:00+09:00`); return isFinite(ms) ? ms : null; }
  const wd = WD.indexOf(String(p.weekday || '').replace('曜日', '').replace('曜', ''));
  if (wd < 0 || m == null) return null;
  const todayStart = Date.UTC(t.y, t.mo - 1, t.d) - JST;
  let add = (wd - t.wd + 7) % 7;
  if (add === 0 && t.min > m + 59) add = 7; // 今日の分は1時間後まで残す
  return todayStart + add * 864e5 + m * 60e3;
}
/* ---------- ルーティン（るるの定期作業）：毎日／毎週／毎月。次に来る1件を強調 ---------- */
// 次にその作業が来る時刻（ミリ秒）。毎時は「次」の対象にしない
function nextRoutineAt(kind, r, t) {
  if (r.every === 'hour') return null;
  const m = parseHM(r.time);
  const dayStart = (y, mo, d) => Date.UTC(y, mo - 1, d) - JST;
  const today = dayStart(t.y, t.mo, t.d);
  if (kind === 'daily') return today + (m < t.min ? 864e5 : 0) + m * 60e3;
  if (kind === 'weekly') {
    let add = (WD.indexOf(String(r.weekday).slice(0, 1)) - t.wd + 7) % 7;
    if (add === 0 && m < t.min) add = 7;
    return today + add * 864e5 + m * 60e3;
  }
  // 毎月：その月にない日（31日など）は月末に寄せる
  const at = (y, mo) => { const last = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return dayStart(y, mo, Math.min(r.day, last)) + m * 60e3; };
  const nowMs0 = today + t.min * 60e3;
  let v = at(t.y, t.mo);
  if (v < nowMs0) v = t.mo === 12 ? at(t.y + 1, 1) : at(t.y, t.mo + 1);
  return v;
}
function untilText(ms) {
  const min = Math.max(0, Math.round(ms / 60e3));
  if (min < 1) return 'まもなく';
  if (min < 60) return `あと${min}分`;
  const h = Math.floor(min / 60);
  if (h < 24) return `あと${h}時間${min % 60 ? (min % 60) + '分' : ''}`;
  return `あと${Math.floor(h / 24)}日`;
}
function renderRoutines() {
  const ul = $('routines'); if (!ul) return;
  const t = jst(nowMs()), now = nowMs();
  renderRoutines.lastMin = Math.floor(t.min);
  const note = $('rtNote'); if (note) note.textContent = `${nameOf('rascalulu')}の定期作業`;
  // 開いている欄は、描き直しても開いたままにする
  const openNow = {}; ul.querySelectorAll('details[data-k]').forEach(d => { openNow[d.dataset.k] = d.open; });
  ul.textContent = '';
  const R = routinesOverride || state.routines;
  const groups = [['daily', '毎日'], ['weekly', '毎週'], ['monthly', '毎月']];
  if (!groups.some(([k]) => R[k].length)) { ul.appendChild(el('li', 'empty', 'ルーティンはまだありません')); renderPlan(); renderUsage(); renderCalendar(); return; }
  // 「次」＝時刻の決まった作業のうち、いまからいちばん近いもの（毎時の作業は含めず、別に出す）
  let next = null;
  groups.forEach(([k]) => R[k].forEach(r => { const at = nextRoutineAt(k, r, t); if (at != null && (!next || at < next.at)) next = { r, k, at }; }));
  const hourly = R.daily.filter(r => r.every === 'hour');
  const hourAt = Date.UTC(t.y, t.mo - 1, t.d) - JST + (t.h + 1) * 3600e3; // 次の正時
  let nextShow = next;
  if (hourly.length && (!next || hourAt < next.at)) nextShow = { r: { time: `${pad2((t.h + 1) % 24)}:00`, text: hourly[0].text, hourly: true }, at: hourAt };
  const working = museWorkNow(t);
  const top = el('li', 'rt-summary');
  // 「いま作業中」「次の作業」「今日の作業」は、上の「今日の予定」欄に移した（v11）。ここは毎時の作業と、毎日・毎週・毎月の一覧
  hourly.forEach(r => top.appendChild(elP('div', 'rt-hourly', `毎時 ${dispName(r.text)}`)));
  if (top.childNodes.length) ul.appendChild(top);
  const whenOf = (k, r) => (k === 'weekly' ? String(r.weekday).slice(0, 1) + ' ' : k === 'monthly' ? `${r.day}日 ` : '') + r.time + (r.approx ? '頃' : '');
  const row = (k, r, { todayList } = {}) => {
    const isToday = k === 'daily' || (k === 'weekly' && String(r.weekday).startsWith(WD[t.wd])) || (k === 'monthly' && r.day === t.d);
    const m = parseHM(r.time);
    const isNext = next && next.r === r && nextShow === next;
    const isNow = working && working.text === r.text && isToday;
    const past = isToday && !isNext && !isNow && m < t.min;
    const li = el('li', 'rt' + (isNext ? ' next' : '') + (isNow ? ' now' : '') + (past ? ' past' : '') + (isToday && k !== 'daily' ? ' today' : ''));
    li.appendChild(el('span', 'rt-when', todayList ? r.time + (r.approx ? '頃' : '') : whenOf(k, r)));
    const what = el('span', 'rt-what'); if (past) what.appendChild(el('span', 'rt-check', '✓ ')); what.appendChild(phraseFrag(dispName(r.text)));
    li.appendChild(what);
    if (isNow) li.appendChild(el('span', 'badge now', '作業中'));
    else if (isNext) li.appendChild(el('span', 'badge next', `次・${untilText(next.at - now)}`));
    else if (todayList && k !== 'daily') li.appendChild(el('span', 'badge', k === 'weekly' ? '毎週' : '毎月'));
    else if (!todayList && k === 'weekly' && isToday) li.appendChild(el('span', 'badge today', '今日'));
    else if (!todayList && k === 'monthly') { const j = jst(nextRoutineAt(k, r, t)); li.appendChild(el('span', 'badge', `次回 ${j.mo}/${j.d}`)); }
    return li;
  };
  const section = (key, title, items, open) => {
    const li = el('li', 'rt-sec'); const d = el('details'); d.dataset.k = key;
    d.open = key in openNow ? openNow[key] : open;
    const sm = el('summary', 'rt-head'); sm.appendChild(el('span', null, title)); sm.appendChild(el('small', null, `${items.length}件`));
    d.appendChild(sm); const inner = el('ul', 'rt-list'); items.forEach(x => inner.appendChild(x)); d.appendChild(inner);
    li.appendChild(d); ul.appendChild(li);
  };
  // 今日の分（時刻順）だけを最初に開く
  const todays = [];
  groups.forEach(([k]) => R[k].forEach(r => {
    if (r.every === 'hour') return;
    if (k === 'daily' || (k === 'weekly' && String(r.weekday).startsWith(WD[t.wd])) || (k === 'monthly' && r.day === t.d)) todays.push([k, r]);
  }));
  const postRow = p => {
    const m = parseHM(p.time), past = m < t.min;
    const li = el('li', 'rt post' + (past ? ' past' : ''));
    li.appendChild(el('span', 'rt-when', p.time));
    const what = el('span', 'rt-what'); if (past) what.appendChild(el('span', 'rt-check', '✓ ')); what.appendChild(phrased('📱 ' + [p.account, p.platform, p.format].filter(Boolean).join(' ') + ' 投稿'));
    li.appendChild(what); li.appendChild(el('span', 'badge post', '投稿'));
    return li;
  };
  const spRow = sp => {
    const past = sp.end <= t.min, live = sp.start <= t.min && t.min < sp.end;
    const li = el('li', 'rt event' + (past ? ' past' : '') + (live ? ' now' : ''));
    li.appendChild(el('span', 'rt-when', hhmm(sp.start)));
    const what = el('span', 'rt-what'); if (past) what.appendChild(el('span', 'rt-check', '✓ ')); what.appendChild(phrased(`${sp.icon} ${sp.title}（オフィスのイベント）`));
    li.appendChild(what); li.appendChild(el('span', 'badge event', live ? 'いま' : 'イベント'));
    return li;
  };
  // 毎時の作業：次の正時の1回だけを今日の作業に入れる（「次の作業」と同じ「次」になる）
  const hourRow = () => {
    const isN = nextShow && nextShow.r.hourly;
    const li = el('li', 'rt hourly' + (isN ? ' next' : ''));
    li.appendChild(el('span', 'rt-when', `${pad2(t.h + 1)}:00`));
    const what = el('span', 'rt-what'); what.appendChild(phraseFrag(dispName(hourly[0].text))); li.appendChild(what);
    li.appendChild(el('span', 'badge' + (isN ? ' next' : ''), isN ? `次・${untilText(hourAt - now)}` : '毎時'));
    return li;
  };
  const hourToday = hourly.length && t.h + 1 < 24 ? [{ m: (t.h + 1) * 60, li: hourRow() }] : [];
  const spToday = specialOf(t);
  const todayRows = [...hourToday, ...todays.map(([k, r]) => ({ m: parseHM(r.time), li: row(k, r, { todayList: true }) })), ...todaysPosts(t).map(({ p, m }) => ({ m, li: postRow(p) })), ...(spToday ? [{ m: spToday.start, li: spRow(spToday) }] : [])].sort((a, b) => a.m - b.m);
  void todayRows; // 今日の分は「今日の予定」欄（renderPlan）に出す
  const sortKey = (k, r) => (k === 'weekly' ? ((WD.indexOf(String(r.weekday).slice(0, 1)) + 6) % 7) * 1440 : k === 'monthly' ? r.day * 1440 : 0) + parseHM(r.time);
  groups.forEach(([k, label]) => {
    const list = R[k].filter(r => r.every !== 'hour').slice().sort((a, b) => sortKey(k, a) - sortKey(k, b));
    if (list.length) section(k, label, list.map(r => row(k, r)), false);
  });
  renderPlan(); renderUsage();
  renderCalendar();
}
/* ---------- 今日の予定（v11）：るるの作業と代表の予定を、時刻順に1つにまとめる ----------
   入れるもの：毎日・今日の曜日・今日の日付のルーティン／毎時の作業の次の1回／投稿予定／オフィスのイベント／代表の予定（予定.md）
   次の予定は大きく、1日の線（6時〜24時）に点で並べ、終わったものは ✓ を付けて残す。10分前に担当キャラが知らせに来る */
const REMIND_MIN = 10;
const ownerOfText = s => { s = String(s || ''); return /meguru/i.test(s) ? 'minitaku' : /ちびたく|chibitaku/i.test(s) ? 'rascalulu' : /トラスト|trust/i.test(s) ? 'chibishiba' : 'rascalulu'; };
function planItems(t) {
  const R = routinesOverride || state.routines || { daily: [], weekly: [], monthly: [] }, out = [];
  [['daily', R.daily || []], ['weekly', (R.weekly || []).filter(r => String(r.weekday).startsWith(WD[t.wd]))], ['monthly', (R.monthly || []).filter(r => r.day === t.d)]].forEach(([k, list]) => list.forEach(r => {
    if (r.every === 'hour') return;
    const m = parseHM(r.time); if (m == null) return;
    out.push({ m, when: r.time + (r.approx ? '頃' : ''), text: dispName(r.text), raw: r.text, who: ownerOfText(r.text), kind: 'rt', tag: k === 'weekly' ? '毎週' : k === 'monthly' ? '毎月' : '' });
  }));
  const hourly = (R.daily || []).find(r => r.every === 'hour');
  if (hourly && t.h + 1 < 24) out.push({ m: (t.h + 1) * 60, when: `${pad2(t.h + 1)}:00`, text: dispName(hourly.text), raw: hourly.text, who: 'rascalulu', kind: 'hourly', tag: '毎時' });
  todaysPosts(t).forEach(({ p, m }) => {
    const nm = String(p.account || ''), ac = ACCTS.find(a => a.name === nm || a.k === nm.toLowerCase() || a.handle === nm);
    out.push({ m, when: p.time, text: '📱 ' + [p.account, p.platform, p.format].filter(Boolean).join(' ') + ' 投稿', who: ac ? ac.owner : 'minitaku', acct: ac ? ac.name : nm, kind: 'post', tag: '投稿' });
  });
  const sp = specialOf(t);
  if (sp) out.push({ m: sp.start, end: sp.end, when: hhmm(sp.start), text: `${sp.icon} ${sp.title}`, who: sp.host || 'rascalulu', kind: 'event', tag: 'イベント' });
  plansSrc().filter(p => p.date === t.ymd).forEach(p => { const m = parseHM(p.time); if (m != null) out.push({ m, when: p.time + (p.approx ? '頃' : ''), text: p.text || 'たくみん予定', hidden: !p.text, who: 'chibishiba', kind: 'boss', tag: '代表' }); });
  // 同じ投稿を二重に数えない（v13）：名前に「投稿」のあるルーティンと、同じ時刻・同じアカウントの投稿予定は1件にまとめる（ルーティンの名前を残す）
  const dup = new Set();
  out.filter(x => x.kind === 'post').forEach(p => {
    const r = out.find(x => x.kind === 'rt' && x.m === p.m && /投稿/.test(x.raw || '') && samePostAcct(x.raw, p.acct));
    if (r) { Object.assign(r, { kind: 'post', acct: p.acct, who: p.who, tag: '投稿' }); dup.add(p); }
  });
  return out.filter(x => !dup.has(x)).sort((a, b) => a.m - b.m || (a.kind === 'boss') - (b.kind === 'boss'));
}
// ルーティンの名前に、投稿予定のアカウント名（または同じ担当のアカウント）が入っているか
function samePostAcct(text, acctName) {
  const s = String(text || '').toLowerCase(), ac = ACCTS.find(a => a.name === acctName || a.k === String(acctName || '').toLowerCase() || a.handle === acctName);
  if (!acctName) return true;
  if (s.includes(String(acctName).toLowerCase())) return true;
  if (ac && [ac.name, ac.k, ac.handle].filter(Boolean).some(v => s.includes(String(v).toLowerCase()))) return true;
  // 名前にどのアカウントも書いていないルーティン（「便利サイトランキング投稿」など）は、同じ時刻の投稿と同じものとみなす
  return !ACCTS.some(a => [a.name, a.k, a.handle].filter(Boolean).some(v => s.includes(String(v).toLowerCase())));
}
/* ---------- 予定の状態（v13） ----------
   予定／もうすぐ／実行中／完了／失敗／未確認（代表の予定は 予定／もうすぐ／過ぎた）
   ✓ は「時刻を過ぎた」だけでは付けない。今日の記録（できごと.md → state.json の events）で確かめられたときだけ：
     朝刊 → 朝刊の記録／巡回 → 巡回の記録（全部「中止」なら失敗）／投稿 → 投稿の記録（アカウントが合うもの）
     そのほか → 「作業」「作業完了」（名前が合うもの。るるは「作業」を終えた時刻に書く決まり＝できごと連携の指示書）／「作業失敗」は失敗
     名前は言い回しが少し違っても合わせる（2文字ずつの重なりで比べる）。ただし別のアカウント名が入っていれば別のもの
   記録のないまま作業の時間（短くて30分、「頃」は＋60分）を過ぎたら「未確認」。オフィスのイベントはページが自分で動かすので、時刻で完了 */
const ST_LABEL = { plan: '予定', soon: 'もうすぐ', live: '実行中', done: '完了', fail: '失敗', unknown: '未確認', passed: '過ぎた' };
const normTask = s => dispName(String(s || '')).replace(/[（(][^）)]*[）)]/g, '').replace(/[\s・、。,.:：!！?？「」『』【】\-ー〜~]/g, '').toLowerCase();
const acctsIn = s => { const t = String(s || '').toLowerCase(); return ACCTS.filter(a => [a.name, a.k, a.handle].filter(Boolean).some(v => t.includes(String(v).toLowerCase()))).map(a => a.k); };
function sameTask(a, b) {
  const x = normTask(a), y = normTask(b); if (!x || !y) return false;
  const ax = acctsIn(a), ay = acctsIn(b);
  if (ax.length && ay.length && !ax.some(k => ay.includes(k))) return false; // meguru と ちびたく は別の作業
  if (x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)))) return true;
  const bg = s => { const o = new Set(); for (let i = 0; i < s.length - 1; i++) o.add(s.slice(i, i + 2)); return o; };
  const A = bg(x), B = bg(y); let n = 0; A.forEach(g => { if (B.has(g)) n++; });
  return A.size + B.size > 0 && 2 * n / (A.size + B.size) >= 0.5;
}
function evidenceKind(x, e) {
  const raw = x.raw || x.text || '';
  if (x.kind === 'post' || (x.kind === 'rt' && /投稿/.test(raw))) {
    if (e.type === 'post') {
      const key = v => { const a = ACCTS.find(q => q.name === v || q.k === String(v || '').toLowerCase() || q.handle === v); return a ? a.k : String(v || '').toLowerCase(); };
      if (!e.acct) return 'done';
      if (x.acct) return key(x.acct) === key(e.acct) ? 'done' : null;   // 投稿予定のアカウントと合うものだけ
      return samePostAcct(raw, e.acct) ? 'done' : null;
    }
  }
  if (x.kind !== 'rt') return null;
  if (/朝刊/.test(raw) && e.type === 'newspaper') return 'done';
  if (/巡回/.test(raw) && e.type === 'patrol') return e.res === 'stopped' ? 'stopped' : 'done';
  const kind = { work: 'done', work_done: 'done', done: 'done', work_fail: 'fail' }[e.type]; if (!kind) return null;
  if (/巡回/.test(raw) && /巡回/.test(e.label || '') && !(acctsIn(e.label).length && acctsIn(raw).length && !acctsIn(e.label).some(k => acctsIn(raw).includes(k)))) return kind;
  return sameTask(raw, e.label) ? kind : null;
}
const PLAN_EARLY = 90; // 「頃」の作業は早めに済むこともあるので、予定の90分前からの記録を見る
function planWithState(t) {
  const items = planItems(t), working = museWorkNow(t), cur = t.min;
  const evs = (state.events || []).map(e => { const ms = Date.parse(e.at); if (isNaN(ms)) return null; const j = jst(ms); return j.ymd === t.ymd && j.min <= cur ? { e, m: j.min } : null; }).filter(Boolean); // これから先の時刻の記録は数えない
  items.forEach(x => { x.ev = []; });
  // 1つの記録は、合う予定のうち時刻がいちばん近いものに付ける（予定の90分前より早い記録は付けない）。午前と午後の巡回などを取り違えないため
  evs.forEach(v => {
    let best = null, bk = null;
    items.forEach(x => { if (x.m - PLAN_EARLY > v.m) return; const k = evidenceKind(x, v.e); if (k && (!best || Math.abs(x.m - v.m) < Math.abs(best.m - v.m))) { best = x; bk = k; } });
    if (best) best.ev.push(bk);
  });
  items.forEach(x => {
    const soon = x.m > cur && x.m - cur <= REMIND_MIN;
    if (x.kind === 'boss') { x.st = x.m <= cur ? 'passed' : soon ? 'soon' : 'plan'; return; }
    if (x.kind === 'event') { x.st = x.end <= cur ? 'done' : x.m <= cur ? 'live' : soon ? 'soon' : 'plan'; return; }
    if (x.kind === 'hourly') { x.st = soon ? 'soon' : 'plan'; return; }
    const ev = x.ev, grace = Math.max(30, museKind(x.raw || x.text).min || 0) + (/頃/.test(x.when) ? 60 : 0);
    if (ev.includes('done')) x.st = 'done';
    else if (ev.includes('fail') || (ev.length && ev.every(k => k === 'stopped'))) x.st = 'fail';
    else if (cur >= x.m + grace) x.st = 'unknown';
    else if ((working && x.raw && working.text === x.raw) || x.m <= cur) x.st = 'live';
    else x.st = soon ? 'soon' : 'plan';
  });
  const next = items.find(x => x.st === 'plan' || x.st === 'soon') || null;
  const mine = items.filter(x => x.kind === 'rt' || x.kind === 'post'); // 今日の作業＝るるたちの作業（毎時・オフィスのイベント・代表の予定は数えない）
  const cnt = k => mine.filter(x => x.st === k).length;
  return { items, next, working, prog: { total: mine.length, done: cnt('done'), live: cnt('live'), fail: cnt('fail'), unknown: cnt('unknown') } };
}
function remindLine(x) {
  const w = String(x.when || '').replace('頃', '');
  if (x.kind === 'post') return `もう少しで${x.acct || ''}は投稿だ！`;
  if (x.kind === 'boss') return x.hidden ? `代表、${w}から予定ですよ` : `代表、${w}から「${short(x.text, 14)}」ですよ`;
  return `もうすぐ${w}、${short(x.text, 16)}だ！`;
}
const whoBadge = x => (x.kind === 'boss' ? 'たくみん' : x.kind === 'post' && x.acct ? `📱${x.acct}` : nameOf(x.who));
function renderPlan() {
  const list = $('planList'); if (!list) return;
  const t = jst(nowMs()), now = nowMs(), cur = t.min;
  const { items, next, working, prog } = planWithState(t);
  const nR = items.filter(x => x.kind !== 'boss').length, nB = items.length - nR;
  $('planNote').textContent = `${t.mo}/${t.d}（${WD[t.wd]}）`;
  // 次の予定（大きく）
  const nx = $('planNext'); nx.textContent = '';
  if (working) nx.appendChild(elP('div', 'pn-now', `いま作業中：${working.kind.icon} ${dispName(working.text)}`));
  if (next) {
    const at = Date.UTC(t.y, t.mo - 1, t.d) - JST + next.m * 60e3;
    const head = el('div', 'pn-head'); head.appendChild(el('span', 'pn-k', '次の予定')); head.appendChild(el('b', 'pn-until', untilText(at - now))); nx.appendChild(head);
    const main = el('div', 'pn-main'); main.appendChild(el('span', 'pn-time', next.when)); main.appendChild(elP('span', 'pn-what' + (next.hidden ? ' hidden-plan' : ''), next.text)); nx.appendChild(main);
    const who = el('div', 'pn-who'); who.appendChild(avatar(next.who)); who.appendChild(el('span', null, next.kind === 'boss' ? (next.hidden ? 'たくみんの予定（内容は公開しません）' : 'たくみんの予定') : `${nameOf(next.who)}の担当`)); nx.appendChild(who);
  } else {
    // 「ぜんぶ終わった」と言えるのは、残りが全部「完了」と確かめられたときだけ
    const open = prog.fail + prog.unknown;
    nx.appendChild(el('div', 'pn-done' + (open ? ' warn' : ''), !items.length ? '今日の予定はありません' : open ? `今日の予定は時刻を過ぎました（未確認・失敗 ${open}件）` : '今日の予定は、ぜんぶ終わりました ✓'));
  }
  // 今日の進み具合（v13）：今日の作業 N件中M件完了。完了・実行中・失敗/未確認を1本の帯に
  const pg = $('planProg');
  if (pg) {
    pg.textContent = '';
    const head = el('div', 'pg-head');
    head.appendChild(el('span', 'pg-k', '今日の作業'));
    const v = el('span', 'pg-v'); v.appendChild(el('b', null, String(prog.done))); v.appendChild(document.createTextNode(` / ${prog.total}件 完了`)); head.appendChild(v);
    pg.appendChild(head);
    const bar = el('div', 'pg-bar'); bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', `今日の作業 ${prog.total}件中 ${prog.done}件完了・実行中 ${prog.live}件・失敗 ${prog.fail}件・未確認 ${prog.unknown}件`);
    const w = n => (prog.total ? (n / prog.total * 100).toFixed(2) : 0) + '%';
    [['done', prog.done], ['live', prog.live], ['fail', prog.fail], ['unknown', prog.unknown]].forEach(([k, n]) => { if (n) { const i = el('i', 'pg-' + k); i.style.width = w(n); bar.appendChild(i); } });
    pg.appendChild(bar);
    const sub = el('div', 'pg-sub');
    [['done', '完了'], ['live', '実行中'], ['fail', '失敗'], ['unknown', '未確認']].forEach(([k, lb]) => { const n = prog[k]; const sp = el('span', 'pg-s pg-s-' + k + (n ? '' : ' zero')); sp.appendChild(el('i')); sp.appendChild(document.createTextNode(`${lb} ${n}`)); sub.appendChild(sp); });
    sub.appendChild(el('span', 'pg-s pg-rest', `残り ${prog.total - prog.done - prog.live - prog.fail - prog.unknown}`));
    pg.appendChild(sub);
  }
  // 1日の線：6時〜24時（もっと早い予定があればそこから）。終わった分は塗り、予定は点、いまは縦線
  const line = $('planLine'); line.textContent = '';
  const st = Math.min(360, ...items.map(x => Math.floor(x.m / 60) * 60)), en = 1440, pos = m => `${Math.max(0, Math.min(100, (m - st) / (en - st) * 100)).toFixed(2)}%`;
  const track = el('div', 'pl-track'); const fill = el('i', 'pl-fill'); fill.style.width = pos(cur); track.appendChild(fill);
  items.forEach(x => { const d = el('i', `pl-dot k-${x.kind} st-${x.st}${x === next ? ' next' : ''}`); d.style.left = pos(x.m); d.title = `${x.when} ${x.text}（${ST_LABEL[x.st]}）`; track.appendChild(d); });
  if (cur >= st) { const nw = el('i', 'pl-now'); nw.style.left = pos(cur); track.appendChild(nw); }
  line.appendChild(track);
  const ticks = el('div', 'pl-ticks');
  for (let h = Math.ceil(st / 180) * 3; h <= 24; h += 3) { const k = el('span', null, String(h)); k.style.left = pos(h * 60); ticks.appendChild(k); }
  line.appendChild(ticks);
  // 一覧：印（✓完了・✕失敗・？未確認・●実行中・▶次）→ 名前 → 状態の札（予定のときは出さない）→ 担当の札
  list.textContent = '';
  if (!items.length) list.appendChild(el('li', 'empty', '今日の予定はありません'));
  const MK = { done: '✓', fail: '✕', unknown: '?', live: '●' };
  items.forEach(x => {
    const li = el('li', `pr k-${x.kind} st-${x.st}${x === next ? ' next' : ''}${x.hidden ? ' hidden-plan' : ''}`);
    li.appendChild(el('span', 'pr-when', x.when));
    const what = el('span', 'pr-what');
    const mk = MK[x.st] || (x === next ? '▶' : ''); if (mk) what.appendChild(el('span', 'pr-mark', mk));
    what.appendChild(phraseFrag(x.text));
    if (x.st !== 'plan' && x.st !== 'done') what.appendChild(el('span', 'pr-st', ST_LABEL[x.st]));
    what.appendChild(el('span', 'pr-who', whoBadge(x)));
    li.title = `${x.when} ${x.text}：${ST_LABEL[x.st]}`;
    li.appendChild(what);
    list.appendChild(li);
  });
  // 更新時刻（v13）：記録（state.json）が古いときは小さく出す。古い記録で「未確認」に見えることがあるため
  const lg = $('planLegend');
  if (lg) {
    lg.textContent = '';
    const sync = state.links && state.links.sync, ms = sync ? Date.parse(sync) : NaN;
    if (!isNaN(ms)) {
      const ago = Math.max(0, Math.round((now - ms) / 60000)), j = jst(ms), old = ago >= 20;
      lg.appendChild(el('span', 'pl-upd' + (old ? ' warn' : ''), `記録の更新 ${j.ymd === t.ymd ? '' : `${j.mo}/${j.d} `}${j.h}:${pad2(j.mi)}${old ? `（${ago >= 120 ? Math.floor(ago / 60) + '時間' : ago + '分'}前・古い）` : ''}`));
    }
    if (qs.has('local')) lg.appendChild(el('span', 'pl-upd', plansLocal ? 'たくみん予定：内容つき（手元だけ）' : 'たくみん予定：内容の読み込み待ち'));
    const pn = $('planNote'); if (pn) pn.title = `${nameOf('rascalulu')}たちの作業 ${nR}件・たくみん予定 ${nB}件`;
  }
}

// 欄の置き場所（2026-12-15 たくみ「3列配置から」）
//  3列（1280px以上）：左＝今日の予定・タスク・ルーティン／真ん中のオフィスの下＝発信ボード・使用量・カレンダー・連携のしくみ／右＝日報・AIチャット（列の高さいっぱい）
//  それより狭いとき：右の列（オフィスのすぐ次に来る列）に 今日の予定→発信ボード→使用量→日報→AIチャット
const planMQ = matchMedia('(min-width:1280px)');
function placePlan() {
  const wide = planMQ.matches, L = document.querySelector('.panel-left'), Rt = document.querySelector('.panel-right'), B = document.querySelector('.panel-bottom');
  const c = $('planCard'), ig = $('instaCard'), us = $('usageCard');
  if (!L || !Rt || !B) return;
  if (wide) {
    if (c && L.firstElementChild !== c) L.prepend(c);
    if (us && B.firstElementChild !== us) B.prepend(us);
    if (ig && B.firstElementChild !== ig) B.prepend(ig);
    const ch = $('chartCard'); if (ch && B.firstElementChild !== ch) B.prepend(ch);
    const wk = $('workCard'); if (wk && ch && ch.nextElementSibling !== wk) ch.after(wk);
  } else {
    if (us && Rt.firstElementChild !== us) Rt.prepend(us);
    if (ig && Rt.firstElementChild !== ig) Rt.prepend(ig);
    if (c && Rt.firstElementChild !== c) Rt.prepend(c);
    const ch = $('chartCard'); if (ch && us && us.nextElementSibling !== ch) us.after(ch); // 稼働のグラフは使用量のすぐ下
    const wk = $('workCard'); if (wk && ch && ch.nextElementSibling !== wk) ch.after(wk);
  }
  L.setAttribute('aria-label', (wide ? '今日の予定・' : '') + 'タスク・ルーティン');
  Rt.setAttribute('aria-label', wide ? '日報・AIチャット' : '今日の予定・発信ボード・使用量・日報・AIチャット');
  B.setAttribute('aria-label', (wide ? '発信ボード・使用量・' : '') + 'カレンダー・連携のしくみ');
}
// 窓をまとめる（2026-12-15 たくみ「窓が多いのかな。システムにもっと寄せて」）
//  3列（1280px以上）のときだけ、左・右・下をそれぞれ1つの窓にして、上のタブで切り替える（9つの窓 → オフィス＋3つの窓）
//  左：予定｜タスク｜ルーティン　下：指標（発信ボード＋使用量）｜カレンダー｜連携のしくみ　右：AIチャット｜日報（夜だけ）
const WINS = [
  { sel: '.panel-left', key: 'left', tabs: [['sch', 'SCH', '予定', ['planCard']], ['tsk', 'TSK', 'タスク', ['tasksCard']], ['rtn', 'RTN', 'ルーティン', ['routinesCard']]] },
  { sel: '.panel-bottom', key: 'bottom', tabs: [['ops', 'OPS', '稼働', ['chartCard', 'workCard']], ['mon', 'MON', '指標', ['instaCard', 'usageCard']], ['cal', 'CAL', 'カレンダー', ['calCard']], ['flw', 'FLW', '連携のしくみ', ['flowCard']]].concat(qs.has('local') ? [['net', 'NET', '巡回ネタ', ['patrolCard']]] : []) },
  { sel: '.panel-right', key: 'right', tabs: [['log', 'LOG', 'AIチャット', ['chatCard']], ['rpt', 'RPT', '日報', ['dailyCard']]] },
];
const tabKey = k => 'office.tab.' + k;
function setTab(win, k) {
  const P = document.querySelector(win.sel); if (!P) return;
  P.querySelectorAll(':scope > .win-tabs [role=tab]').forEach(b => { const on = b.dataset.k === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on) b.classList.remove('ping'); });
  P.querySelectorAll(':scope > .win-pane').forEach(p => { p.hidden = p.dataset.k !== k; });
  try { localStorage.setItem(tabKey(win.key), k); } catch (_) {}
  const chat = $('chat'); if (k === 'log' && chat) chat.scrollTop = chat.scrollHeight;
}
function buildWins() {
  WINS.forEach(win => {
    const P = document.querySelector(win.sel); if (!P || P.classList.contains('win')) return;
    P.classList.add('win');
    const bar = el('div', 'win-tabs'); bar.setAttribute('role', 'tablist');
    win.tabs.forEach(([k, code, label, ids]) => {
      const b = el('button', 'win-tab'); b.type = 'button'; b.dataset.k = k; b.setAttribute('role', 'tab'); b.id = 'tab-' + k;
      b.appendChild(el('span', 'wt-code', code)); b.appendChild(el('span', 'wt-label', label));
      b.onclick = () => setTab(win, k);
      b.onkeydown = e => { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return; const bs = [...bar.querySelectorAll('[role=tab]:not([hidden])')]; const i = bs.indexOf(b); const n = bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length]; n.focus(); n.click(); };
      bar.appendChild(b);
      const pane = el('div', 'win-pane' + (ids.length > 1 ? ' multi' : '')); pane.dataset.k = k; pane.setAttribute('role', 'tabpanel'); pane.setAttribute('aria-labelledby', b.id);
      ids.forEach(id => { const c = $(id); if (c) pane.appendChild(c); });
      P.appendChild(pane);
    });
    P.prepend(bar);
    let k0 = null; try { k0 = localStorage.getItem(tabKey(win.key)); } catch (_) {}
    setTab(win, win.tabs.some(t => t[0] === k0) ? k0 : win.tabs[0][0]);
  });
  syncTabs();
}
function unbuildWins() {
  WINS.forEach(win => {
    const P = document.querySelector(win.sel); if (!P || !P.classList.contains('win')) return;
    P.querySelectorAll(':scope > .win-pane').forEach(p => { while (p.firstChild) P.insertBefore(p.firstChild, p); p.remove(); });
    P.querySelector(':scope > .win-tabs')?.remove(); P.classList.remove('win');
  });  const d = $('dailyCard'), ch = $('chatCard'); if (d && ch && d.nextElementSibling !== ch) ch.before(d); // 狭い画面の並び（日報→チャット）に戻す
}
// 中身がすべて隠れているタブ（昼の日報）は出さない。選んでいたタブが消えたら最初のタブへ
function syncTabs() {
  WINS.forEach(win => {
    const P = document.querySelector(win.sel); if (!P || !P.classList.contains('win')) return;
    let cur = null;
    P.querySelectorAll(':scope > .win-pane').forEach(p => {
      const empty = [...p.children].every(c => c.hidden);
      const b = P.querySelector(`#tab-${p.dataset.k}`); if (b && b.hidden !== empty) b.hidden = empty;
      if (!p.hidden) cur = empty ? null : p.dataset.k;
    });
    if (!cur) { const first = win.tabs.find(t => !P.querySelector(`#tab-${t[0]}`).hidden); if (first) setTab(win, first[0]); }
  });
}
// その欄の入っているタブを開く（上の要約の札・カレンダーの「今日の予定」から飛ぶとき）
function revealCard(id) {
  const c = $(id); const pane = c && c.closest('.win-pane'); if (!pane || !pane.hidden) return;
  const win = WINS.find(w => pane.parentElement.matches(w.sel)); if (win) setTab(win, pane.dataset.k);
}
function layoutWins() { placePlan(); if (planMQ.matches) buildWins(); }
planMQ.addEventListener('change', () => { unbuildWins(); layoutWins(); });
layoutWins();
{ const qt = new URLSearchParams(location.search).get('tab'); if (qt) setTimeout(() => { const b = $('tab-' + qt); if (b) b.click(); }, 0); } // ?tab=flw などで開くタブを選ぶ（確認用）

/* ---------- 使用量（v11）：るる（Muse）と Claude を並べて、使用率を棒で。70・80・90% に目盛り ----------
   取得していない・古い・リセットを過ぎたときは「未取得」と出し、古い数を新しいように見せない */
const USAGE_STALE_H = { muse: 3, claude: 3 }; // Claude はターミナルで Claude Code を使ったときだけ更新される（デスクトップアプリでは止まる）ため、3時間で「古い」
/* ---------- グラフ（2026-12-15 たくみ「グラフや図とか足していいよ」） ----------
   稼働：直近24時間の動き（1時間ごとの棒）と、依頼書の流れ（未着手・作業中・今日完了の帯）。使用量：週の使用率の7日の線。
   色は2つだけ（青緑＝Claude・動き、橙＝るる）。色覚の点検（dataviz の validate_palette）を昼・夜それぞれで通した色 */
const SVGNS = 'http://www.w3.org/2000/svg';
const sv = (tag, at = {}, parent) => { const n = document.createElementNS(SVGNS, tag); for (const k in at) n.setAttribute(k, at[k]); if (parent) parent.appendChild(n); return n; };
let chtTip = null;
function tipShow(target, rows) {
  if (!chtTip) { chtTip = el('div', 'cht-tip'); chtTip.setAttribute('role', 'status'); document.body.appendChild(chtTip); }
  chtTip.textContent = '';
  rows.forEach(([v, k, cls]) => { const r = el('div', 'ct-row'); if (cls) r.appendChild(el('i', 'ct-key ' + cls)); r.appendChild(el('b', null, v)); if (k) r.appendChild(el('span', null, k)); chtTip.appendChild(r); });
  const b = target.getBoundingClientRect(); chtTip.hidden = false;
  const w = chtTip.offsetWidth, x = Math.min(innerWidth - w - 8, Math.max(8, b.left + b.width / 2 - w / 2));
  chtTip.style.left = x + 'px'; chtTip.style.top = Math.max(8, b.top - chtTip.offsetHeight - 8) + 'px';
}
function tipHide() { if (chtTip) chtTip.hidden = true; }
function hoverable(node, rows) { node.setAttribute('tabindex', '0'); node.addEventListener('pointerenter', () => tipShow(node, rows())); node.addEventListener('pointerleave', tipHide); node.addEventListener('focus', () => tipShow(node, rows())); node.addEventListener('blur', tipHide); }
const EV_KIND = { stamp_new: '新作スタンプ', stamp_ok: '審査通過', stamp_sales: 'スタンプ売上', patrol: '巡回', post: '投稿', done: '完了', start: '着手', moc: '依頼書', consult: '相談', research: '調査', work: '作業', milestone: '節目', grow: '伸びた' };
let chartKey = '';
// グラフは入れ物の実際の幅（px）で描く。viewBox を固定にすると、広い窓で字や棒が引き伸ばされて大きくなるため（2026-12-15）
const pxW = (id, d) => { const e = $(id); return Math.round((e && e.clientWidth) || 0) || d; };
// 縦の目盛り：最大が4以下なら1ずつ、それより大きければ偶数にそろえて半分の所にも
const yTicks = mx => mx <= 4 ? Array.from({ length: mx + 1 }, (_, i) => i) : [0, mx / 2, mx];
const evenUp = m => m <= 4 ? m : Math.ceil(m / 2) * 2;
function renderCharts() {
  const card = $('chartCard'); if (!card) return;
  const now = nowMs(), t = jst(now), hourMs = 3600e3, end = Math.floor(now / hourMs) * hourMs + hourMs;
  const evs = (state.events || []).filter(e => e.at && Date.parse(e.at) > end - 24 * hourMs && Date.parse(e.at) <= now);
  const pend = (state.status && state.status.moc_pending) || 0, work = (state.status && state.status.moc_working) || 0;
  const doneToday = (state.events || []).filter(e => e.type === 'done' && e.at && jst(Date.parse(e.at)).ymd === t.ymd).length;
  const uh = state.usage_history || [];
  const key = JSON.stringify([Math.floor(now / 60e3), evs.length, pend, work, doneToday, uh.length, uh[uh.length - 1], state.usage, document.documentElement.className, pxW('chtAct', 0), pxW('usageTrend', 0)]);
  if (key === chartKey) return; chartKey = key;
  $('chartNote').textContent = `直近24時間 ${evs.length}件`;
  // 直近24時間の動き：1時間ごとの棒（1系列なので凡例なし）
  const fa = $('chtAct'); fa.textContent = '';
  fa.appendChild(el('figcaption', 'cht-cap', '直近24時間の動き'));
  const bins = Array.from({ length: 24 }, (_, i) => ({ from: end - (24 - i) * hourMs, items: [] }));
  evs.forEach(e => { const i = Math.floor((Date.parse(e.at) - (end - 24 * hourMs)) / hourMs); if (bins[i]) bins[i].items.push(e); });
  const W = pxW('chtAct', 300), H = 128, pl = 22, pr = 4, pt = 8, pb = 22, iw = W - pl - pr, ih = H - pt - pb;
  const mx = evenUp(Math.max(2, ...bins.map(b => b.items.length))), step = iw / 24, bw = Math.max(3, Math.min(14, step * .62));
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cht-svg', role: 'img', 'aria-label': `直近24時間の動き。合計${evs.length}件。いちばん多い時間は${Math.max(...bins.map(b => b.items.length))}件` });
  yTicks(mx).forEach(v => { const y = pt + ih - v / mx * ih; sv('line', { x1: pl, x2: W - pr, y1: y, y2: y, class: v ? 'cht-grid' : 'cht-base' }, svg); const tx = sv('text', { x: pl - 4, y: y + 3, class: 'cht-ax', 'text-anchor': 'end' }, svg); tx.textContent = v; });
  bins.forEach((b, i) => {
    const x = pl + i * step + (step - bw) / 2, n = b.items.length, h = n / mx * ih, y = pt + ih - h, r = Math.min(3, h / 2, bw / 2);
    if (n) sv('path', { d: `M${x},${pt + ih}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${pt + ih}Z`, class: 'cht-bar' }, svg);
    const hr = jst(b.from).h;
    if (hr % 6 === 0) { const tx = sv('text', { x: x + bw / 2, y: H - 6, class: 'cht-ax', 'text-anchor': 'middle' }, svg); tx.textContent = hr + '時'; }
    const hit = sv('rect', { x: pl + i * step, y: pt, width: step, height: ih, class: 'cht-hit' }, svg);
    hoverable(hit, () => {
      const kinds = {}; b.items.forEach(e => { const k = EV_KIND[e.type] || 'そのほか'; kinds[k] = (kinds[k] || 0) + 1; });
      return [[`${n}件`, `${pad2(hr)}時台`, 'k1'], ...Object.entries(kinds).map(([k, v]) => [`${v}`, k])];
    });
  });
  const nowX = pl + iw - (end - now) / hourMs * step; sv('line', { x1: nowX, x2: nowX, y1: pt, y2: pt + ih, class: 'cht-now' }, svg);
  fa.appendChild(svg);
  // 依頼書の流れ：未着手・作業中・今日完了の帯（数は帯の上に直接書く。色だけに頼らない）
  const fp = $('chtPipe'); fp.textContent = '';
  fp.appendChild(el('figcaption', 'cht-cap', '依頼書の流れ'));
  const segs = [['未着手', pend, 'p-wait'], ['作業中', work, 'p-work'], ['今日完了', doneToday, 'p-done']]; // 色：未着手＝橙、作業中＝灰、完了＝青緑（仕事の流れの欄と同じ）
  const tot = segs.reduce((a, s) => a + s[1], 0);
  const bar = el('div', 'pipe-bar'); bar.setAttribute('role', 'img'); bar.setAttribute('aria-label', segs.map(s => `${s[0]}${s[1]}件`).join('、'));
  segs.forEach(([k, v, cls]) => { if (!v) return; const s = el('span', 'pipe-seg ' + cls); s.style.flexGrow = v; hoverable(s, () => [[`${v}件`, k]]); bar.appendChild(s); });
  if (!tot) bar.appendChild(el('span', 'pipe-empty', '依頼書はありません'));
  fp.appendChild(bar);
  const lg = el('div', 'pipe-legend');
  segs.forEach(([k, v, cls]) => { const s = el('span', 'pl-item'); s.appendChild(el('i', 'pl-sw ' + cls)); s.appendChild(el('span', null, k)); s.appendChild(el('b', null, String(v))); lg.appendChild(s); });
  fp.appendChild(lg);
  renderForecast(now, t, uh);
}
// 使用量の見通し（2026-12-15）：今週の使用率を、週の始まり（＝前のリセット、0%）から今までの平均ペースで、リセットまで伸ばす
//  実線＝記録（週の始まりの0%と、1時間ごとの記録）、点線＝このペースが続いたときの見通し。100%に届くところで止める
function weekOf(k, now) {
  const u = state.usage && state.usage[k]; if (!u || u.week == null || !u.at) return null;
  const R = Date.parse(k === 'muse' ? u.reset : u.week_reset), at = Date.parse(u.at); if (isNaN(R) || isNaN(at)) return null;
  const S = R - 7 * 864e5; if (at <= S || at > R || now > R) return null;
  const rate = u.week / ((at - S) / 3600e3);   // 1時間あたりの%
  const proj = u.week + rate * (R - at) / 3600e3;
  const hit = u.week >= 100 ? at : rate > 0 ? at + (100 - u.week) / rate * 3600e3 : null;
  const daysLeft = (R - at) / 864e5;
  return { k, p: u.week, at, S, R, rate, proj, hit: hit != null && hit <= R ? hit : null, perDay: rate * 24, budget: daysLeft > 0 ? Math.max(0, (100 - u.week) / daysLeft) : null };
}
const fmtDT = ms => { const j = jst(ms); return `${j.mo}/${j.d} ${j.h}時`; };
function renderForecast(now, t, uh) {
  const ul = $('usage'); if (!ul) return;
  let tr = $('usageTrend'); if (!tr) { tr = el('figure', 'cht us-trend'); tr.id = 'usageTrend'; ul.after(tr); }
  tr.textContent = ''; tr.appendChild(el('figcaption', 'cht-cap', '今週の使用率と見通し'));
  const ws = [['muse', nameOf('rascalulu'), 's2'], ['claude', 'Claude', 's1']].map(([k, label, cls]) => { const w = weekOf(k, now); return w && Object.assign(w, { label, cls }); }).filter(Boolean);
  if (!ws.length) { tr.appendChild(el('p', 'cht-empty', '今週の使用率がまだありません')); return; }
  const x0 = Math.min(...ws.map(w => w.S)), x1 = Math.max(...ws.map(w => w.R));
  const TW = pxW('usageTrend', 300), TH = 156, tl = 28, trr = 10, tt = 20, tb = 22, tw = TW - tl - trr, th = TH - tt - tb;
  const X = ms => tl + (ms - x0) / (x1 - x0) * tw, Y = v => tt + th - Math.min(100, v) / 100 * th;
  const svg = sv('svg', { viewBox: `0 0 ${TW} ${TH}`, class: 'cht-svg', role: 'img', 'aria-label': '今週の使用率と見通し。' + ws.map(w => `${w.label} いま${w.p}%、${w.hit ? fmtDT(w.hit) + 'ごろ100%に届く見通し' : 'リセット時に約' + Math.round(w.proj) + '%の見通し'}`).join('。') });
  // 目盛りの数字は 0・50・100 だけ（70〜90 に字を詰めない）。80 は字なしの点線で目安に
  [0, 50, 80, 100].forEach(v => { const y = Y(v); sv('line', { x1: tl, x2: tl + tw, y1: y, y2: y, class: v === 0 ? 'cht-base' : v === 80 ? 'cht-grid th' : 'cht-grid' }, svg); if (v !== 80) { const tx = sv('text', { x: tl - 5, y: y + 4, class: 'cht-ax', 'text-anchor': 'end' }, svg); tx.textContent = v; } });
  const dstep = tw / ((x1 - x0) / 864e5) < 44 ? 2 : 1; let di = 0; // 1日の幅が狭いときは、日付を1日おきに
  for (let d = Math.ceil((x0 + JST) / 864e5) * 864e5 - JST; d <= x1; d += 864e5) { if (di++ % dstep) continue; const j = jst(d); const tx = sv('text', { x: X(d), y: TH - 5, class: 'cht-ax', 'text-anchor': 'middle' }, svg); tx.textContent = `${j.mo}/${j.d}`; sv('line', { x1: X(d), x2: X(d), y1: tt + th, y2: tt + th + 3, class: 'cht-base' }, svg); }
  const nx = X(Math.min(now, x1)); sv('line', { x1: nx, x2: nx, y1: tt, y2: tt + th, class: 'cht-now' }, svg);
  const tn = sv('text', { x: nx, y: tt - 8, class: 'cht-ax', 'text-anchor': 'middle' }, svg); tn.textContent = '今';
  ws.forEach(w => {
    const rec = [[w.S, 0], ...uh.filter(x => x[w.k] != null).map(x => [Date.parse(x.h + ':00:00+09:00'), x[w.k]]).filter(([ms]) => ms > w.S && ms < w.at), [w.at, w.p]];
    sv('path', { d: rec.map(([ms, v], i) => `${i ? 'L' : 'M'}${X(ms).toFixed(1)},${Y(v).toFixed(1)}`).join(''), class: 'cht-line ' + w.cls }, svg);
    const ex = w.hit || w.R, ev = w.hit ? 100 : w.proj;
    sv('path', { d: `M${X(w.at).toFixed(1)},${Y(w.p).toFixed(1)}L${X(ex).toFixed(1)},${Y(ev).toFixed(1)}`, class: 'cht-line proj ' + w.cls }, svg);
    if (w.hit) sv('circle', { cx: X(w.hit), cy: Y(100), r: 3.5, class: 'cht-ring ' + w.cls }, svg);
    sv('circle', { cx: X(w.at), cy: Y(w.p), r: 4, class: 'cht-dot ' + w.cls }, svg);
    sv('line', { x1: X(w.R), x2: X(w.R), y1: tt, y2: tt + th, class: 'cht-reset ' + w.cls }, svg);
    const hit = sv('rect', { x: X(w.at) - 8, y: Y(w.p) - 8, width: 16, height: 16, class: 'cht-hit' }, svg);
    hoverable(hit, () => [[`${w.p}%`, `${w.label} ${fmtDT(w.at)} 取得`, w.cls], [`1日 約${Math.round(w.perDay)}%`, '今週の平均ペース']]);
  });
  tr.appendChild(svg);
  // 表：数でも読めるように（色だけに頼らない）
  const tb2 = el('table', 'fc-table'), hd = el('tr');
  ['', 'いま', 'リセット時の見通し', '100%に届く', '残りを均等に使うと'].forEach(h => hd.appendChild(el('th', null, h)));
  const thead = el('thead'); thead.appendChild(hd); tb2.appendChild(thead);
  const body = el('tbody');
  ws.forEach(w => {
    const r = el('tr'), nm = el('th'); nm.setAttribute('scope', 'row'); nm.appendChild(el('i', 'ct-key ' + w.cls)); nm.appendChild(document.createTextNode(w.label)); r.appendChild(nm);
    r.appendChild(el('td', null, `${w.p}%`));
    r.appendChild(el('td', w.proj >= 100 ? 'warn' : null, w.proj >= 100 ? '100%を超える' : `約${Math.round(w.proj)}%`));
    r.appendChild(el('td', w.hit ? 'warn' : null, w.hit ? `${fmtDT(w.hit)}ごろ` : '届かない見込み'));
    r.appendChild(el('td', null, w.budget == null ? '—' : `1日 ${w.budget < 10 ? Math.round(w.budget * 10) / 10 : Math.round(w.budget)}%まで`));
    [...r.querySelectorAll('td')].forEach((td, i) => td.dataset.l = ['いま', 'リセット時の見通し', '100%に届く', '残りを均等に使うと'][i]); // 狭い幅で縦に並べるときの見出し
    body.appendChild(r);
  });
  tb2.appendChild(body); tr.appendChild(tb2);
  tr.appendChild(el('p', 'fc-note', '今週の平均ペースで伸ばした見通し'));
}
// 仕事の流れ（2026-12-15 たくみ「指標をもっと深掘りしたい」）：依頼書が届いてから完了するまで。題名は出さず、時間と数だけ
const median = a => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const fmtDur = h => h == null ? '—' : h < 1 ? `${Math.max(1, Math.round(h * 60))}分` : h < 48 ? `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)}時間` : `${Math.round(h / 24 * 10) / 10}日`;
let workKey = '';
function renderWork() {
  const card = $('workCard'); if (!card) return;
  const now = nowMs(), f = state.moc_flow || { queue: [], working: [], log: [] };
  const key = JSON.stringify([Math.floor(now / 600e3), f, document.documentElement.className, pxW('workDaily', 0), pxW('workSpread', 0)]);
  if (key === workKey) return; workKey = key;
  const log = f.log.map(x => Object.assign({ t: Date.parse(x.at) }, x)).filter(x => x.t <= now);
  const in7 = log.filter(x => x.t > now - 7 * 864e5), prev7 = log.filter(x => x.t <= now - 7 * 864e5 && x.t > now - 14 * 864e5);
  const lead = median(in7.map(x => x.lead_h)), work = median(in7.filter(x => x.work_h != null).map(x => x.work_h));
  const since = log.length ? log[0].t : null, full14 = since != null && since <= now - 14 * 864e5;
  $('workNote').textContent = log.length ? `完了 ${log.length}件の記録` : '記録なし';
  // 数の札
  const tiles = $('workTiles'); tiles.textContent = '';
  const tile = (label, big, sub, cls) => { const d = el('div', 'wt' + (cls ? ' ' + cls : '')); d.appendChild(el('span', 'wt-l', label)); d.appendChild(el('b', 'wt-v', big)); d.appendChild(el('span', 'wt-s', sub)); tiles.appendChild(d); };
  tile('届いてから完了まで', fmtDur(lead), lead == null ? '7日の完了なし' : `中央値・7日 ${in7.length}件`);
  tile('作業時間', fmtDur(work), work == null ? '着手の記録がまだない' : `中央値・着手から完了`);
  tile('7日の完了', `${in7.length}件`, full14 ? `前の7日 ${prev7.length}件` : `記録は${jst(since ?? now).mo}/${jst(since ?? now).d}から`);
  const oldest = f.queue.length ? f.queue[0] : null;
  tile('いちばん長く待っている', oldest == null ? 'なし' : fmtDur(oldest), oldest == null ? '未着手の依頼書なし' : `未着手 ${f.queue.length}件のうち`, oldest != null && oldest >= 72 ? 'warn' : '');
  // 日ごとの完了（14日）
  const fd = $('workDaily'); fd.textContent = ''; fd.appendChild(el('figcaption', 'cht-cap', '日ごとの完了 14日'));
  const t = jst(now), day0 = Date.UTC(t.y, t.mo - 1, t.d) - JST, days = Array.from({ length: 14 }, (_, i) => ({ from: day0 - (13 - i) * 864e5, n: 0, items: [] }));
  log.forEach(x => { const i = Math.floor((x.t - (day0 - 13 * 864e5)) / 864e5); if (days[i]) { days[i].n++; days[i].items.push(x); } });
  const W = pxW('workDaily', 300), H = 128, pl = 22, pr = 4, pt = 8, pb = 22, iw = W - pl - pr, ih = H - pt - pb, mx = evenUp(Math.max(2, ...days.map(d => d.n))), step = iw / 14, bw = Math.max(4, Math.min(22, step * .62));
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cht-svg', role: 'img', 'aria-label': '日ごとの完了。' + days.filter(d => d.n).map(d => { const j = jst(d.from); return `${j.mo}/${j.d} ${d.n}件`; }).join('、') });
  yTicks(mx).forEach(v => { const y = pt + ih - v / mx * ih; sv('line', { x1: pl, x2: W - pr, y1: y, y2: y, class: v ? 'cht-grid' : 'cht-base' }, svg); const tx = sv('text', { x: pl - 4, y: y + 3, class: 'cht-ax', 'text-anchor': 'end' }, svg); tx.textContent = v; });
  days.forEach((d, i) => {
    const x = pl + i * step + (step - bw) / 2, h = d.n / mx * ih, y = pt + ih - h, r = Math.min(3, h / 2, bw / 2), j = jst(d.from);
    if (d.n) sv('path', { d: `M${x},${pt + ih}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${pt + ih}Z`, class: 'cht-bar' + (i === 13 ? ' today' : '') }, svg);
    if (i % 2 === 1 || i === 13) { const tx = sv('text', { x: x + bw / 2, y: H - 6, class: 'cht-ax', 'text-anchor': 'middle' }, svg); tx.textContent = i === 13 ? '今日' : `${j.d}`; }
    const hit = sv('rect', { x: pl + i * step, y: pt, width: step, height: ih, class: 'cht-hit' }, svg);
    hoverable(hit, () => [[`${d.n}件`, `${j.mo}/${j.d}（${WD[j.wd]}）の完了`, 'k1'], ...(d.n ? [[fmtDur(median(d.items.map(x => x.lead_h))), '届いてから完了まで（中央値）']] : [])]);
  });
  fd.appendChild(svg);
  // 待っている依頼書（未着手・作業中）：1件ずつ、待っている長さの横棒
  const fq = $('workQueue'); fq.textContent = ''; fq.appendChild(el('figcaption', 'cht-cap', '待っている依頼書'));
  const rows = [...f.working.map(h => ['作業中', h, 'q-work']), ...f.queue.map(h => ['未着手', h, 'q-wait'])];
  if (!rows.length) fq.appendChild(el('p', 'cht-empty', '待っている依頼書はありません'));
  const qmax = Math.max(24, ...rows.map(r => r[1])), list = el('ol', 'q-list');
  rows.slice(0, 7).forEach(([k, h, cls]) => {
    const li = el('li', 'q-row'), bar = el('span', 'q-bar'), fill = el('i', cls); fill.style.width = `${Math.max(2, h / qmax * 100)}%`; bar.appendChild(fill);
    li.appendChild(el('span', 'q-k', k)); li.appendChild(bar); li.appendChild(el('b', 'q-v', fmtDur(h)));
    hoverable(li, () => [[fmtDur(h), k === '作業中' ? '着手してから' : '届いてから', cls === 'q-work' ? 's1' : 's2']]);
    list.appendChild(li);
  });
  fq.appendChild(list);
  if (rows.length > 7) fq.appendChild(el('p', 'q-more', `ほか ${rows.length - 7}件`));
  // 完了までの時間の散らばり（30日）：1件＝1つの点。横は時間（対数の目盛り）、重なる点は上に積む
  const fs = $('workSpread'); fs.textContent = ''; fs.appendChild(el('figcaption', 'cht-cap', '届いてから完了までの時間 30日'));
  if (!log.length) { fs.appendChild(el('p', 'cht-empty', 'まだ完了の記録がありません')); return; }
  const SW = pxW('workSpread', 620), SH = 92, sl = 14, sr = 14, sb = 22, lo = Math.log10(5 / 60), hi = Math.log10(24 * 14), sx = h => sl + (Math.log10(Math.min(24 * 14, Math.max(5 / 60, h))) - lo) / (hi - lo) * (SW - sl - sr);
  const s3 = sv('svg', { viewBox: `0 0 ${SW} ${SH}`, class: 'cht-svg', role: 'img', 'aria-label': `届いてから完了までの時間。30日で${log.length}件、中央値 ${fmtDur(median(log.map(x => x.lead_h)))}` });
  const base = SH - sb; sv('line', { x1: sl, x2: SW - sr, y1: base, y2: base, class: 'cht-base' }, s3);
  [[10 / 60, '10分'], [1, '1時間'], [6, '6時間'], [24, '1日'], [72, '3日'], [168, '7日']].forEach(([h, lb]) => { const x = sx(h); sv('line', { x1: x, x2: x, y1: 4, y2: base, class: 'cht-grid' }, s3); const tx = sv('text', { x, y: SH - 6, class: 'cht-ax', 'text-anchor': 'middle' }, s3); tx.textContent = lb; });
  const md = median(log.map(x => x.lead_h)), mx2 = sx(md);
  sv('line', { x1: mx2, x2: mx2, y1: 0, y2: base, class: 'cht-med' }, s3);
  const ml = sv('text', { x: mx2 + 5, y: 12, class: 'cht-lab' }, s3); ml.textContent = `中央値 ${fmtDur(md)}`;
  const stacks = {};
  log.forEach(x => {
    const cx = sx(x.lead_h), b = Math.round(cx / 9), lvl = stacks[b] = (stacks[b] || 0) + 1, cy = base - 5 - (lvl - 1) * 9;
    sv('circle', { cx: b * 9, cy, r: 4, class: 'cht-dot s1' + (x.t > now - 7 * 864e5 ? '' : ' old') }, s3);
    const hit = sv('rect', { x: b * 9 - 6, y: cy - 6, width: 12, height: 12, class: 'cht-hit' }, s3); const j = jst(x.t);
    hoverable(hit, () => [[fmtDur(x.lead_h), `届いてから完了まで`, 's1'], [x.work_h != null ? fmtDur(x.work_h) : '記録なし', '作業時間'], [`${j.mo}/${j.d} ${pad2(j.h)}:${pad2(j.mi)}`, '完了']]);
  });
  fs.appendChild(s3);
  fs.title = '1点が1件。濃い点はこの7日、薄い点はそれより前';
}
// 上の帯の要約（2026-12-15）：次の予定・るるの使用量・未着手の依頼書を小さな数字で。押すとその欄へ
let kpiKey = '';
function renderKpis() {
  const box = $('kpis'); if (!box) return;
  const t = jst(nowMs()), now = nowMs(), cur = t.min;
  const { next } = planWithState(t); // 「今日の予定」欄と同じ「次」
  void cur;
  const m = (state.usage || {}).muse;
  const mOk = m && m.at && m.week != null && now - Date.parse(m.at) <= USAGE_STALE_H.muse * 3600e3 && !(m.reset && Date.parse(m.reset) <= now);
  const pend = (state.status && state.status.moc_pending) || 0;
  const lv = !mOk ? 'na' : m.week >= 90 ? 'lv3' : m.week >= 80 ? 'lv2' : m.week >= 70 ? 'lv1' : '';
  const k = [next && next.when, next && next.text, mOk ? m.week : '-', lv, pend, nameOf('rascalulu')].join('|');
  if (k === kpiKey) return; kpiKey = k;
  box.textContent = '';
  const chip = (cls, label, val, sub, target, tip) => {
    const b = el('button', 'kpi ' + cls); b.type = 'button'; b.title = tip;
    b.appendChild(el('span', 'kpi-k', label)); b.appendChild(el('b', 'kpi-v', val)); if (sub) b.appendChild(el('span', 'kpi-s', sub));
    b.onclick = () => { revealCard(target); const c = $(target); if (c) { c.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); flashCard(target); } };
    box.appendChild(b);
  };
  chip('k-next', '次', next ? next.when : '—', next ? (dispName(next.text).length <= 12 ? dispName(next.text) : '') : '予定なし', 'planCard', next ? `次の予定：${next.when} ${dispName(next.text)}` : '今日の予定はぜんぶ終わりました');
  chip('k-use ' + lv, nameOf('rascalulu'), mOk ? `${m.week}%` : '未取得', '', 'usageCard', mOk ? `${nameOf('rascalulu')}の週の使用量 ${m.week}%` : `${nameOf('rascalulu')}の使用量：未取得`);
  chip('k-moc' + (pend ? ' has' : ''), '依頼書', String(pend), '', 'tasks', `未着手の依頼書 ${pend}件`);
}
function usageBar(label, pct, reset, ok, oldPct) {
  // oldPct：古い数字（取得から時間がたったもの）。消さずに灰色で「前の値」として残す
  const row = el('div', 'us-row' + (ok && pct != null ? (pct >= 90 ? ' lv3' : pct >= 80 ? ' lv2' : pct >= 70 ? ' lv1' : '') : oldPct != null ? ' old' : ' none'));
  row.appendChild(el('span', 'us-k', label));
  const bar = el('span', 'us-bar'); const f = el('i'); f.style.width = ok && pct != null ? `${pct}%` : oldPct != null ? `${oldPct}%` : '0%'; bar.appendChild(f);
  [70, 80, 90].forEach(v => { const k = el('b'); k.style.left = `${v}%`; bar.appendChild(k); });
  row.appendChild(bar);
  row.appendChild(el('span', 'us-v', ok && pct != null ? `${pct}%` : oldPct != null ? `前 ${oldPct}%` : '未取得'));
  if (reset) { const j = jst(Date.parse(reset)); row.appendChild(el('span', 'us-reset', `リセット ${j.mo}/${j.d}（${WD[j.wd]}）${hhmm(j.min)}`)); }
  return row;
}
function renderUsage() {
  const ul = $('usage'); if (!ul) return;
  const u = state.usage || {}, now = nowMs();
  ul.textContent = '';
  let warn = false;
  const at = v => { const j = jst(Date.parse(v)); return `${j.mo}/${j.d} ${hhmm(j.min)} 取得`; };
  const item = (k, title, sub, rows, d) => {
    const li = el('li', 'us'); const head = el('div', 'us-head');
    head.appendChild(avatar(k === 'muse' ? 'rascalulu' : 'claude')); head.appendChild(el('b', null, title)); head.appendChild(el('span', 'us-sub', sub));
    const old = !d || !d.at || now - Date.parse(d.at) > USAGE_STALE_H[k] * 3600e3;
    head.appendChild(el('span', 'us-at' + (old ? ' warn' : ''), !d || !d.at ? '未取得' : at(d.at) + (old ? '・古い' : '')));
    if (old) warn = true;
    li.appendChild(head);
    rows.forEach(([label, pct, reset]) => {
      const passed = reset && Date.parse(reset) <= now, ok = !!d && !old && !passed;
      li.appendChild(usageBar(label, pct, ok ? reset : null, ok, !ok && d && d.at && !passed && pct != null ? pct : null));
    });
    if (old && k === 'claude' && d && d.at) li.appendChild(el('p', 'us-hint', `${Math.floor((now - Date.parse(d.at)) / 3600e3)}時間前の数字です。ターミナルで Claude Code を使うと新しくなります`));
    li.classList.toggle('stale', old);
    ul.appendChild(li);
  };
  const m = u.muse || null, c = u.claude || null;
  item('muse', nameOf('rascalulu'), 'Muse', [['週', m && m.week, m && m.reset]], m);
  item('claude', nameOf('claude'), 'Claude Code', [['5時間', c && c.five, c && c.five_reset], ['週', c && c.week, c && c.week_reset]], c);
  const none = !(m && m.at) && !(c && c.at);
  const note = $('usageNote'); note.textContent = none ? '未取得' : warn ? '未取得・古いものあり' : '最新'; note.className = warn ? 'warn' : '';
}

/* ---------- カレンダー：月表示。今日を強調し、毎週・毎月のルーティンと投稿予定のある日に点を付ける ----------
   日を押すと、その日のルーティンと投稿予定が下に出る（出すのはこの2つだけ） */
let calYM = null, calSel = null, calKey = '';
function itemsOn(y, mo, d) {
  const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  const ymd = `${y}-${pad2(mo)}-${pad2(d)}`;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const R = routinesOverride || state.routines;
  const rt = [];
  R.daily.forEach(r => rt.push({ kind: 'daily', r }));
  R.weekly.filter(r => String(r.weekday).startsWith(WD[wd])).forEach(r => rt.push({ kind: 'weekly', r }));
  R.monthly.filter(r => Math.min(r.day, last) === d).forEach(r => rt.push({ kind: 'monthly', r }));
  const posts = state.posts.filter(p => (p.date ? p.date === ymd : String(p.weekday || '').startsWith(WD[wd])) && parseHM(p.time) != null);
  const rtPost = rt.some(x => /投稿/.test(x.r.text || '')); // 名前に「投稿」とあるルーティン（月曜の投稿など）も投稿の日
  const sp = specialOf({ y, mo, d, wd });
  return { rt, posts, rtPost, sp, wd, ymd, mo, d };
}
function renderCalendar(force) {
  const box = $('cal'); if (!box) return;
  const t = jst(nowMs());
  if (!calYM) calYM = { y: t.y, mo: t.mo };
  if (!calSel) calSel = t.ymd;
  const key = JSON.stringify([t.ymd, calYM, calSel, routinesOverride || state.routines, state.posts, plansSrc(), planItems(t).length]);
  if (!force && key === calKey) return;
  calKey = key;
  const { y, mo } = calYM;
  $('calMonth').textContent = `${y}年${mo}月`;
  box.textContent = '';
  ['月', '火', '水', '木', '金', '土', '日'].forEach((w, i) => box.appendChild(el('span', 'cal-wd' + (i === 5 ? ' sat' : i === 6 ? ' sun' : ''), w)));
  const lead = (new Date(Date.UTC(y, mo - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  for (let i = 0; i < lead; i++) box.appendChild(el('span', 'cal-pad'));
  for (let d = 1; d <= days; d++) {
    const it = itemsOn(y, mo, d);
    const hasRt = it.rt.some(x => x.kind !== 'daily'), hasPost = it.posts.length > 0 || it.rtPost;
    const b = el('button', 'cal-d' + (it.ymd === t.ymd ? ' today' : '') + (it.ymd === calSel ? ' sel' : '') + (it.wd === 6 ? ' sat' : it.wd === 0 ? ' sun' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', String(it.ymd === calSel));
    b.setAttribute('aria-label', `${mo}月${d}日（${WD[it.wd]}）${it.ymd === t.ymd ? '今日' : ''}${hasRt ? '・ルーティンあり' : ''}${hasPost ? '・投稿予定あり' : ''}`);
    b.appendChild(el('span', 'cal-n', String(d)));
    const dots = el('span', 'cal-dots');
    if (hasRt) dots.appendChild(el('i', 'd-rt'));
    if (hasPost) dots.appendChild(el('i', 'd-post'));
    b.appendChild(dots);
    b.onclick = () => { calSel = it.ymd; renderCalendar(); };
    b.tabIndex = it.ymd === calSel || (!calSel.startsWith(`${y}-${pad2(mo)}`) && d === 1) ? 0 : -1;
    b.dataset.d = d;
    box.appendChild(b);
  }
  if (!box._keys) {
    box._keys = true;
    box.addEventListener('keydown', ev => {
      const b = ev.target.closest && ev.target.closest('.cal-d'); if (!b) return;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[ev.key]; if (!step) return;
      ev.preventDefault();
      const nd = Number(b.dataset.d) + step, last = box.querySelectorAll('.cal-d').length;
      if (nd < 1 || nd > last) { calMove(step < 0 ? -1 : 1); const all = box.querySelectorAll('.cal-d'); const tgt = step < 0 ? all[all.length - 1] : all[0]; if (tgt) { calSel = `${calYM.y}-${pad2(calYM.mo)}-${pad2(Number(tgt.dataset.d))}`; renderCalendar(true); box.querySelector('.cal-d.sel')?.focus(); } return; }
      calSel = `${calYM.y}-${pad2(calYM.mo)}-${pad2(nd)}`; renderCalendar(true); box.querySelector('.cal-d.sel')?.focus();
    });
  }
  // 選んだ日の予定
  const [sy, sm, sdd] = calSel.split('-').map(Number);
  const it = itemsOn(sy, sm, sdd);
  const tm = jst(nowMs() + 864e5).ymd;
  const det = $('calDay'); det.textContent = '';
  det.appendChild(el('div', 'cal-day-head', `${calSel === t.ymd ? '今日 ' : calSel === tm ? '明日 ' : ''}${sm}/${sdd}（${WD[it.wd]}）`));
  const rows = [
    ...it.posts.map(p => ({ m: parseHM(p.time), when: p.time, text: [p.account, p.platform, p.format].filter(Boolean).join(' ') + ' 投稿', cls: 'c-post', post: p })),
    ...it.rt.map(({ kind, r }) => ({ m: r.every === 'hour' ? -1 : parseHM(r.time), when: r.every === 'hour' ? '毎時' : r.time + (r.approx ? '頃' : ''), text: dispName(r.text), cls: 'c-rt' + (kind === 'daily' ? ' daily' : '') })),
    ...(it.sp ? [{ m: it.sp.start, when: hhmm(it.sp.start), text: `${it.sp.icon} ${it.sp.title}`, cls: 'c-ev' }] : []),
    ...plansSrc().filter(p => p.date === calSel).map(p => ({ m: parseHM(p.time), when: p.time + (p.approx ? '頃' : ''), text: p.text ? `たくみん：${p.text}` : 'たくみん予定', cls: 'c-boss' })),
  ].filter(r => !(r.cls === 'c-post' && r.post && it.rt.some(({ r: q }) => parseHM(q.time) === r.m && /投稿/.test(q.text || '') && samePostAcct(q.text, r.post.account))))
    .sort((a, b) => a.m - b.m); // 同じ投稿を二重に数えない（今日の予定欄と同じまとめ方）
  if (calSel === t.ymd && rows.length) {
    // 件数は「今日の予定」欄と同じ（同じ planItems で数える）
    const pw = planWithState(t); // 件数は「今日の予定」欄の一覧・進み具合バーと同じ数え方
    const go = el('button', 'cal-goto', `今日の予定 ${pw.items.length}件（うち今日の作業 ${pw.prog.total}件）↗`);
    go.type = 'button';
    go.onclick = () => { revealCard('planCard'); const c = $('planCard'); if (c) { c.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); flashCard('planList'); } };
    det.appendChild(go);
    return;
  }
  const ul = el('ul', 'cal-list');
  if (!rows.length) ul.appendChild(el('li', 'empty', '予定はありません'));
  rows.forEach(r => { const li = el('li', r.cls); li.appendChild(el('span', 'cal-when', r.when)); li.appendChild(el('span', 'cal-what', r.text)); ul.appendChild(li); });
  det.appendChild(ul);
}
function calMove(step) {
  const t = jst(nowMs());
  if (!calYM) calYM = { y: t.y, mo: t.mo };
  if (step === 0) { calYM = { y: t.y, mo: t.mo }; calSel = t.ymd; }
  else { let mo = calYM.mo + step, y = calYM.y; if (mo < 1) { mo = 12; y--; } if (mo > 12) { mo = 1; y++; } calYM = { y, mo }; calSel = y === t.y && mo === t.mo ? t.ymd : `${y}-${pad2(mo)}-01`; }
  renderCalendar(true);
}
if ($('calPrev')) { $('calPrev').onclick = () => calMove(-1); $('calNext').onclick = () => calMove(1); $('calToday').onclick = () => calMove(0); }

function todaysPosts(t) {
  return state.posts.filter(p => {
    if (p.date) return p.date === t.ymd;
    return String(p.weekday || '').startsWith(WD[t.wd]);
  }).map(p => ({ p, m: parseHM(p.time) })).filter(x => x.m != null);
}

function toast(text) {
  const tt = $('toast'); tt.textContent = text; tt.classList.add('show');
  clearTimeout(toast.h); toast.h = setTimeout(() => tt.classList.remove('show'), 4200);
}

/* ---------- canvas ---------- */
const canvas = $('scene');
const ctx = canvas.getContext('2d');
const stageEl = $('stage'), scrollEl = $('stageScroll');
let scale = 1, dpr = 1;
const bg = document.createElement('canvas');
const bgc = bg.getContext('2d');
let bgKey = '';

function resize() {
  const w = scrollEl.clientWidth;
  const narrow = window.innerWidth <= 560;
  scale = Math.max(narrow ? 0.6 : 0.3, w / SW);
  dpr = Math.min(3, window.devicePixelRatio || 1);
  const cssW = Math.round(SW * scale), cssH = Math.round(SH * scale);
  stageEl.style.width = cssW + 'px';
  canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
  bg.width = canvas.width; bg.height = canvas.height;
  bgKey = '';
  if (cssW > w) scrollEl.scrollLeft = (cssW - w) / 2;
  $('scrollHint').classList.toggle('show', cssW > w + 4);
}
new ResizeObserver(() => resize()).observe(scrollEl);

const base = c => c.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
function poly(c, pts, fill, stroke, lw = 1) {
  c.beginPath(); c.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; c.stroke(); }
}
const up = (p, h) => ({ x: p.x, y: p.y - h });
function box(c, gx, gy, w, d, h, top, left, right, stroke = 'rgba(60,40,20,.35)') {
  const A0 = iso(gx, gy), B0 = iso(gx + w, gy), C0 = iso(gx + w, gy + d), D0 = iso(gx, gy + d);
  poly(c, [D0, C0, up(C0, h), up(D0, h)], left, stroke);
  poly(c, [B0, C0, up(C0, h), up(B0, h)], right, stroke);
  poly(c, [up(A0, h), up(B0, h), up(C0, h), up(D0, h)], top, stroke);
}
// 画面に対して横長の台（会議テーブル）：奥行き s0..s1、左右 d0..d1
function prismSD(c, s0, s1, d0, d1, h, top, front, stroke = 'rgba(60,40,20,.35)') {
  const P = (s, d) => iso((s + d) / 2, (s - d) / 2);
  const a = P(s0, d0), b = P(s0, d1), cc = P(s1, d1), dd = P(s1, d0);
  poly(c, [dd, cc, up(cc, h), up(dd, h)], front, stroke);
  poly(c, [up(a, h), up(b, h), up(cc, h), up(dd, h)], top, stroke);
  // 脚
  c.fillStyle = 'rgba(60,40,20,.55)';
  [[s1, d0 + 0.5], [s1, d1 - 0.5]].forEach(([s, d]) => { const p = P(s, d); c.fillRect(p.x - 2, p.y - 2, 4, 3); });
}
// 壁の上に平らに描く: side 'R' は奥右の壁（gy=0）、'L' は奥左の壁（gx=0）。(u,v) は壁の上の座標
function onWall(c, side, t, fn) {
  c.save(); base(c);
  if (side === 'R') { const p = iso(t, 0); c.transform(1, 0.5, 0, 1, p.x, p.y); }
  else { const p = iso(0, t); c.transform(1, -0.5, 0, 1, p.x, p.y); }
  fn(c); c.restore();
}
const wallLen = n => n * HW; // 壁に沿った横幅（画面のx）

function zoneOf(gx, gy) {
  if (gx < 8.1 && gy < 8.1) return 'meet';
  if (gx < 5 && gy >= 18.4) return 'break';
  if (gx >= 23.75 && gy < 6.9) return 'archive';
  if (gx >= 25 && gy >= 18.4) return 'entrance';
  return 'office';
}
const FLOOR = { // v6：濃紺の床。部屋ごとに少しだけ色を変える
  office: ['#1d2944', '#212e4b'], meet: ['#183247', '#1b374d'], break: ['#18363a', '#1b3c40'],
  archive: ['#272446', '#2b284d'], entrance: ['#242a38', '#282f3e'],
};
const FLOOR_DAY = { // v8：朝モードの床（明るいグレー。部屋ごとにうすく色を変える）
  office: ['#e6eaf0', '#dfe4ec'], meet: ['#dfeaf1', '#d7e4ec'], break: ['#dcefea', '#d3e8e2'],
  archive: ['#e6e3f1', '#dedaec'], entrance: ['#e4e6ea', '#dcdfe4'],
};
// 朝の見た目か（ページと部屋を明るくする）
const dayLook = t => !isDark(t);
const floorOf = t => (dayLook(t) ? FLOOR_DAY : FLOOR);

function drawBackground(t) {
  const c = bgc;
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, bg.width, bg.height);
  base(c);
  const day = dayLook(t), FL = floorOf(t);
  c.fillStyle = day ? '#d9e1ec' : '#0f1a30'; c.fillRect(0, 0, SW, SH);
  // 床
  for (let gx = 0; gx < GX; gx++) for (let gy = 0; gy < GY; gy++) {
    const z = zoneOf(gx + 0.5, gy + 0.5);
    poly(c, [iso(gx, gy), iso(gx + 1, gy), iso(gx + 1, gy + 1), iso(gx, gy + 1)], FL[z][(gx + gy) % 2]);
  }
  // オフィス中央のラグ
  poly(c, [iso(8.4, 4.6), iso(24.75, 4.6), iso(24.75, 22.6), iso(8.4, 22.6)], 'rgba(44,201,181,.07)', 'rgba(44,201,181,.35)', 1.5);
  poly(c, [iso(8.9, 5.1), iso(24.25, 5.1), iso(24.25, 22.1), iso(8.9, 22.1)], null, 'rgba(44,201,181,.18)', 1);
  // 部屋の境目（点線）
  c.save(); c.setLineDash([5, 4]); c.strokeStyle = day ? 'rgba(30,110,130,.28)' : 'rgba(125,200,225,.28)'; c.lineWidth = 1.5;
  const seg = (a, b) => { const p = iso(...a), q2 = iso(...b); c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(q2.x, q2.y); c.stroke(); };
  seg([8.1, 0], [8.1, 5.75]); seg([0, 8.1], [5.5, 8.1]);           // 会議室
  seg([0, 18.4], [3.25, 18.4]); seg([5, 21], [5, 24]);              // 休憩室
  seg([23.75, 0], [23.75, 4.25]); seg([26, 6.9], [30, 6.9]);        // 資料室
  seg([25, 18.4], [25, 19.75]); seg([26.9, 18.4], [30, 18.4]);      // 玄関
  c.restore();
  // 壁
  const L0 = iso(0, 0), L1 = iso(0, GY), R1 = iso(GX, 0);
  const WC = day ? ['#eef1f5', '#f8f9fb', '#d6dee8', '#dfe6ee', '#c6d2df', 'rgba(30,60,90,.18)'] : ['#16213a', '#1a2643', '#22345a', '#273b63', '#2c4370', 'rgba(125,200,225,.22)'];
  poly(c, [L0, L1, up(L1, WALL), up(L0, WALL)], WC[0], WC[5]);
  poly(c, [L0, R1, up(R1, WALL), up(L0, WALL)], WC[1], WC[5]);
  poly(c, [L0, L1, up(L1, 7), up(L0, 7)], WC[2]);
  poly(c, [L0, R1, up(R1, 7), up(L0, 7)], WC[3]);
  poly(c, [up(L1, WALL), up(L0, WALL), up(R1, WALL), up(R1, WALL + 5), up(L0, WALL + 5), up(L1, WALL + 5)], WC[4]);
  // 壁の下のふちに、うすいティールの線
  c.strokeStyle = 'rgba(44,201,181,.35)'; c.lineWidth = 1;
  c.beginPath(); const e0 = up(L1, 7), e1 = up(L0, 7), e2 = up(R1, 7); c.moveTo(e0.x, e0.y); c.lineTo(e1.x, e1.y); c.lineTo(e2.x, e2.y); c.stroke();

  // 窓（奥右の壁：会議室の上／奥左の壁：オフィスの横）
  WINDOWS.forEach(([side, t0, len]) => drawWindow(c, side, t0, len, t));
  // 掲示板（朝刊を貼る場所）
  onWall(c, 'R', 7.75, w => {
    const W = wallLen(5.2);
    w.fillStyle = day ? '#c6d2df' : '#2c4370'; w.fillRect(0, -88, W, 58);
    w.fillStyle = day ? '#e3eaf2' : '#22355a'; w.fillRect(2, -86, W - 4, 54);
    w.strokeStyle = 'rgba(44,201,181,.5)'; w.lineWidth = 1; w.strokeRect(2.5, -85.5, W - 5, 53);
    const hasToday = (state.newspaper || {}).date === t.ymd && t.min >= hm(8, 1);
    w.fillStyle = '#fffdf4'; w.fillRect(10, -80, 52, 42);
    w.fillStyle = '#24304f'; w.font = 'bold 9px sans-serif'; w.fillText('朝刊', 14, -70);
    w.fillStyle = hasToday ? '#7d8597' : '#d8d2c4';
    for (let i = 0; i < 4; i++) w.fillRect(14, -64 + i * 6, 40 - (i % 2) * 10, 2);
    w.fillStyle = '#e66'; w.beginPath(); w.arc(36, -80, 2.2, 0, 7); w.fill();
    w.fillStyle = '#fff6d6'; w.fillRect(70, -78, 26, 22); w.fillStyle = '#e9f3ff'; w.fillRect(102, -74, 22, 26);
    w.fillStyle = '#5a8'; w.beginPath(); w.arc(83, -78, 2, 0, 7); w.fill();
    w.fillStyle = '#58a'; w.beginPath(); w.arc(113, -74, 2, 0, 7); w.fill();
    w.fillStyle = day ? '#0d7d70' : '#8eeee0'; w.font = 'bold 8px sans-serif'; w.fillText('掲示板', W - 34, -36);
  });
  // 時計
  onWall(c, 'R', 21.0, w => {
    w.fillStyle = '#f4f7fb'; w.strokeStyle = '#2cc9b5'; w.lineWidth = 2;
    w.beginPath(); w.arc(12, -64, 10, 0, 7); w.fill(); w.stroke();
    const a1 = (t.h % 12 + t.mi / 60) / 12 * Math.PI * 2, a2 = t.mi / 60 * Math.PI * 2;
    w.strokeStyle = '#24304f'; w.lineWidth = 1.6;
    w.beginPath(); w.moveTo(12, -64); w.lineTo(12 + Math.sin(a1) * 5, -64 - Math.cos(a1) * 5); w.stroke();
    w.lineWidth = 1; w.beginPath(); w.moveTo(12, -64); w.lineTo(12 + Math.sin(a2) * 8, -64 - Math.cos(a2) * 8); w.stroke();
  });
  // 休憩室のポスター
  onWall(c, 'L', 23.2, w => {
    w.fillStyle = '#fff6e6'; w.fillRect(6, -78, 34, 40); w.strokeStyle = '#c9a77c'; w.strokeRect(6, -78, 34, 40);
    w.fillStyle = '#e8873a'; w.beginPath(); w.arc(23, -62, 9, 0, 7); w.fill();
    w.fillStyle = '#5b4126'; w.font = 'bold 7px sans-serif'; w.fillText('きゅうけい', 7, -42);
  });
  // 資料室の壁の棚
  onWall(c, 'R', 24.25, w => {
    const W = wallLen(5.0);
    for (let row = 0; row < 3; row++) {
      const y = -86 + row * 24;
      w.fillStyle = '#3a5688'; w.fillRect(0, y + 18, W, 4);
      let x = 3; let k = row * 7;
      while (x < W - 6) { const bw = 5 + (k * 7) % 5; w.fillStyle = ['#7b4a8f', '#c96f4a', '#4a7b8f', '#d9b44a', '#5f8f4a', '#8f4a5f'][k % 6]; w.fillRect(x, y + 4 + (k % 3), bw, 14 - (k % 3)); x += bw + 1; k++; }
    }
  });

  // 部屋の名前
  label(c, '会議室', up(iso(0, 6.6), 70)); // 壁の札（床だと会議中にキャラで隠れるため）
  label(c, '休憩室', iso(4.3, 23.5));
  label(c, '資料室・保管室', iso(29.4, 5.9));
}
function label(c, text, p) {
  const fs = Math.max(12, 12.5 / scale); // 部屋の名前も画面の上で12px以上
  c.font = `bold ${fs}px sans-serif`;
  const w = c.measureText(text).width + 14;
  c.fillStyle = 'rgba(9,16,31,.85)'; c.strokeStyle = 'rgba(44,201,181,.55)'; c.lineWidth = 1;
  roundRect(c, p.x - w / 2, p.y - fs * 0.8, w, fs * 1.55, 7); c.fill(); c.stroke();
  c.fillStyle = '#cfeff0'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(text, p.x, p.y - fs * 0.05);
  c.textAlign = 'left'; c.textBaseline = 'alphabetic';
}
function roundRect(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function skyColors(t0) {
  if (isNight(t0)) return ['#0c1430', '#1f2d55'];
  const t = sceneT(t0); // 手動の朝は、昼の空にする
  if (t.min < hm(7, 30)) return ['#f6c39b', '#cfe3f3'];
  if (isDusk(t)) return ['#f1a46b', '#f7d9a8'];
  if (t.min >= hm(18, 30)) return ['#23305e', '#4a4f86'];
  const wk = weatherKey();
  if (wk === 'rain' || wk === 'cloudy' || wk === 'snow') return ['#a9b6c4', '#d5dde5'];
  return ['#8fd0f2', '#dff3fc'];
}
// 窓の外の景色を描く（2Dの窓と3Dの窓で同じ絵を使う）。(x, y) から幅 W・高さ H の範囲
// 昼は青空とビル、夕方は夕焼け、夜は福岡の夜景（ビルの明かり・タワー・ドーム）
const hash01 = n => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };
function drawView(w, x, y, W, H, t) {
  const u = H / 74;
  const night = isDark(t);
  const dusk = !night && lightMode === 'auto' && (isDusk(t) || t.min < hm(7, 30));
  const wk = weatherKey(), gloomy = wk === 'rain' || wk === 'cloudy' || wk === 'snow';
  w.save(); w.beginPath(); w.rect(x, y, W, H); w.clip();
  const [s1, s2] = night ? ['#060b1c', '#1a2650'] : skyColors(t);
  const g = w.createLinearGradient(0, y, 0, y + H); g.addColorStop(0, s1); g.addColorStop(1, s2);
  w.fillStyle = g; w.fillRect(x, y, W, H);
  if (night) {
    w.fillStyle = 'rgba(255,255,255,.85)';
    for (let i = 0; i < Math.max(8, W / (9 * u)); i++) w.fillRect(x + hash01(i) * W, y + hash01(i + 50) * H * 0.45, 1.2 * u, 1.2 * u);
    if (!gloomy) {
      w.fillStyle = '#f5e9b8'; w.beginPath(); w.arc(x + W * 0.82, y + 14 * u, 7 * u, 0, 7); w.fill();
      w.fillStyle = s1; w.beginPath(); w.arc(x + W * 0.82 + 3 * u, y + 12 * u, 6 * u, 0, 7); w.fill();
    }
  } else if (!gloomy) {
    w.fillStyle = dusk ? '#ffb070' : '#ffe27a'; w.beginPath(); w.arc(x + W * 0.82, y + 14 * u, 7 * u, 0, 7); w.fill();
  }
  if (gloomy || (!night && t.mo >= 6 && t.mo <= 8)) {
    w.fillStyle = night ? 'rgba(120,130,160,.45)' : 'rgba(255,255,255,.8)';
    [[0.25, 12, 7], [0.33, 10, 9], [0.44, 13, 6], [0.66, 11, 8], [0.75, 13, 6]].forEach(([fx, dy, r]) => { w.beginPath(); w.arc(x + W * fx, y + dy * u, r * u, 0, 7); w.fill(); });
  }
  // 街（奥のビル → 手前のビル）
  const base = y + H;
  const bodyFar = night ? '#121b33' : dusk ? '#6e6a8f' : '#9fb3cc';
  const bodyNear = night ? '#0c1428' : dusk ? '#4f4c70' : '#8197b4';
  // ドーム（球場の屋根）
  w.fillStyle = bodyFar; w.beginPath(); w.ellipse(x + W * 0.2, base - 10 * u, 16 * u, 10 * u, 0, Math.PI, 0); w.fill();
  [[bodyFar, 0.55, 26, 0], [bodyNear, 1, 20, 1]].forEach(([col, hk, maxH, layer]) => {
    let bx = x - 4 * u, i = layer * 100;
    while (bx < x + W) {
      const bw = (9 + hash01(i) * 12) * u, bh = (14 + hash01(i + 7) * maxH) * u * (layer ? 0.75 : 1);
      w.fillStyle = col; w.fillRect(bx, base - bh, bw, bh);
      if (night) { // ビルの明かり
        for (let wy = base - bh + 3 * u; wy < base - 2 * u; wy += 4 * u) for (let wx = bx + 2 * u; wx < bx + bw - 2 * u; wx += 3.2 * u) {
          if (hash01(i * 13 + wx * 0.7 + wy * 1.3) < (layer ? 0.38 : 0.28)) { w.fillStyle = hash01(wx + wy) < 0.2 ? '#9fe8ff' : '#ffd98a'; w.fillRect(wx, wy, 1.4 * u, 1.6 * u); }
        }
      }
      bx += bw + 1.5 * u; i++;
    }
  });
  // タワー（細長い三角の塔）
  const tx = x + W * 0.62, th = 60 * u;
  w.fillStyle = night ? '#16223f' : dusk ? '#5b587e' : '#8aa1c0';
  w.beginPath(); w.moveTo(tx - 4 * u, base); w.lineTo(tx + 4 * u, base); w.lineTo(tx + 1 * u, base - th); w.lineTo(tx - 1 * u, base - th); w.closePath(); w.fill();
  if (night) {
    const tg = w.createLinearGradient(0, base - th, 0, base); tg.addColorStop(0, 'rgba(44,201,181,.95)'); tg.addColorStop(1, 'rgba(110,140,255,.25)');
    w.strokeStyle = tg; w.lineWidth = 1.2 * u;
    w.beginPath(); w.moveTo(tx - 3.6 * u, base); w.lineTo(tx - 0.8 * u, base - th); w.moveTo(tx + 3.6 * u, base); w.lineTo(tx + 0.8 * u, base - th); w.stroke();
    w.fillStyle = '#ff6b6b'; w.fillRect(tx - 0.8 * u, base - th - 3 * u, 1.6 * u, 1.6 * u);
  }
  if (night) { const hz = w.createLinearGradient(0, base - 16 * u, 0, base); hz.addColorStop(0, 'rgba(44,201,181,0)'); hz.addColorStop(1, 'rgba(44,201,181,.18)'); w.fillStyle = hz; w.fillRect(x, base - 16 * u, W, 16 * u); }
  w.restore();
}
function drawWindow(c, side, t0, len, t) {
  onWall(c, side, t0, w => {
    const W = wallLen(len), top = WIN_TOP, H = WIN_H;
    drawView(w, 0, top, W, H, t);
    // 窓わく（細い白わく・3枚の窓）
    w.strokeStyle = '#e9f1fb'; w.lineWidth = 3; w.strokeRect(0, top, W, H);
    w.lineWidth = 1.5; w.beginPath();
    for (let k = 1; k < 3; k++) { w.moveTo(W * k / 3, top); w.lineTo(W * k / 3, top + H); }
    w.stroke();
    w.strokeStyle = 'rgba(44,201,181,.6)'; w.lineWidth = 1; w.strokeRect(-1.5, top - 1.5, W + 3, H + 3);
    w.fillStyle = '#3a5688'; w.fillRect(-4, top + H + 1, W + 8, 4);
  });
}
// 雨・雪（窓の中だけ、毎フレーム）
function drawWeatherFx(now) {
  const wk = weatherKey();
  if (wk !== 'rain' && wk !== 'snow') return;
  const tt = now / 1000;
  WINDOWS.forEach(([side, t0, len]) => onWall(ctx, side, t0, w => {
    const W = wallLen(len), top = WIN_TOP, H = WIN_H;
    w.save(); w.beginPath(); w.rect(0, top, W, H); w.clip();
    if (wk === 'rain') {
      w.strokeStyle = 'rgba(80,110,160,.7)'; w.lineWidth = 1;
      for (let i = 0; i < 18; i++) { const x = (i * 11 + tt * 20) % W, y = top + ((i * 17 + tt * 90) % H); w.beginPath(); w.moveTo(x, y); w.lineTo(x - 2, y + 6); w.stroke(); }
    } else {
      w.fillStyle = '#fff';
      for (let i = 0; i < 16; i++) { const x = (i * 13 + Math.sin(tt + i) * 4) % W, y = top + ((i * 19 + tt * 18) % H); w.beginPath(); w.arc(x, y, 1.4, 0, 7); w.fill(); }
    }
    w.restore();
  }));
}

/* 家具・キャラ（奥から順に描く） */
function drawTaskBadge(id, p) {
  const tk = window.officeTasks && window.officeTasks.deskBadge ? window.officeTasks.deskBadge(id) : null;
  if (!tk || !tk.open) return;
  const txt = `タスク ${tk.open > 99 ? '99+' : tk.open}`;
  ctx.save(); ctx.font = 'bold 12px sans-serif';
  const bw = Math.max(18, ctx.measureText(txt).width + 10);
  ctx.fillStyle = tk.late ? '#d23c3c' : '#e8873a'; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
  roundRect(ctx, p.x - bw / 2, p.y - 9, bw, 18, 9); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt, p.x, p.y + 0.5);
  ctx.restore();
}

function deskDrawable(c, t) {
  const boss = c.id === 'chibishiba';
  const [cx, cy] = c.desk, w = boss ? 2.2 : 1.8, d = boss ? 1.4 : 1.25, h = boss ? 20 : 18;
  const gx = cx - w / 2, gy = cy - d / 2;
  return { depth: cx + cy, draw: () => {
    if (boss) drawBossDesk(gx, gy, w, d, h);
    else box(ctx, gx, gy, w, d, h, '#fbfcfd', '#d9dee6', '#c4cad4', 'rgba(70,80,100,.45)'); // 白いデスク（天板・左側面・右側面）
    // 天板のマット（役割の色。代表は深い緑の革に金の線）
    const mat = [up(iso(gx + 0.1, gy + 0.12), h), up(iso(gx + w - 0.1, gy + 0.12), h), up(iso(gx + w - 0.1, gy + d - 0.12), h), up(iso(gx + 0.1, gy + d - 0.12), h)];
    if (boss) poly(ctx, mat, '#1f4a3e', '#d4a52c', 1.5);
    else poly(ctx, mat, hexA(c.color, 0.22), hexA(c.color, 0.45), 1);
    const on = A[c.id] && A[c.id].visible && !isNightEmpty(t);
    if (c.id === 'claude') drawLaptop(gx, gy, h, on);
    else {
      // モニター（机の左端・裏側が見える）
      const m0 = iso(gx + 0.15, gy + 0.35), m1 = iso(gx + 0.7, gy + 0.35);
      poly(ctx, [up(m0, h), up(m1, h), up(m1, h + 19), up(m0, h + 19)], '#2b3440', '#111');
      poly(ctx, [up(m0, h + 2), up(m1, h + 2), up(m1, h + 4), up(m0, h + 4)], on ? '#7fd4c1' : '#3b4a6b');
    }
    drawDeskProp(c, gx, gy, w, d, h);
    // ちびしばの「代表」プレート
    if (c.id === 'chibishiba') {
      const p = iso(cx + 0.55, cy + 0.32);
      ctx.save(); ctx.translate(p.x, p.y - h - 3);
      ctx.fillStyle = '#6b4f10'; ctx.fillRect(-2, 2, 4, 4);                       // 台
      ctx.fillStyle = '#d4a52c'; roundRect(ctx, -24, -15, 48, 19, 4); ctx.fill();  // 大きめのプレート
      ctx.strokeStyle = '#8a6a12'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,240,180,.8)'; ctx.lineWidth = 1; roundRect(ctx, -21, -12, 42, 13, 3); ctx.stroke();
      ctx.fillStyle = '#3a2a00'; ctx.font = 'bold 14px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('代表', 0, 0);
      ctx.restore(); ctx.textAlign = 'left';
    }
    // 机の前面に、まだ終わっていないタスクの数（tasks.js から。期限切れがあれば赤）
    drawTaskBadge(c.id, up(iso(gx + w * 0.5, gy + d), h * 0.5));
    // Claudeのランプ
    if (c.id === 'claude') {
      const p = iso(gx + w - 0.2, gy + 0.25);
      const on = A.claude.visible && (state.status.claude_working || isNight(t));
      ctx.fillStyle = '#555'; ctx.fillRect(p.x - 1, p.y - h - 16, 2, 16);
      ctx.fillStyle = on ? '#ffd36b' : '#8a8a8a'; ctx.beginPath(); ctx.arc(p.x, p.y - h - 17, 5, Math.PI, 0); ctx.fill();
      if (on) { const g = ctx.createRadialGradient(p.x, p.y - h - 14, 1, p.x, p.y - h - 14, 26); g.addColorStop(0, 'rgba(255,214,110,.55)'); g.addColorStop(1, 'rgba(255,214,110,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y - h - 14, 26, 0, 7); ctx.fill(); }
    }
  } };
}
// 色に透明度を付ける（'#rrggbb' → rgba）
function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
// Claudeのノートパソコン（コード画面）
function drawLaptop(gx, gy, h, on) {
  const b = [up(iso(gx + 0.15, gy + 0.3), h), up(iso(gx + 0.95, gy + 0.3), h), up(iso(gx + 0.95, gy + 0.85), h), up(iso(gx + 0.15, gy + 0.85), h)];
  poly(ctx, b, '#c5ccd5', '#5b6680', 1);                                    // キーボード側
  const s0 = up(iso(gx + 0.15, gy + 0.3), h), s1 = up(iso(gx + 0.95, gy + 0.3), h);
  poly(ctx, [s0, s1, up(s1, 22), up(s0, 22)], '#2b3440', '#111', 1);         // 画面
  const scr = [up(s0, 2), up(s1, 2), up(s1, 20), up(s0, 20)];
  poly(ctx, scr.map((q, i) => ({ x: q.x + (i === 0 || i === 3 ? 2 : -2), y: q.y })), on ? '#14202e' : '#1d2533');
  if (on) {                                                                   // コードの行
    const cols = ['#e8873a', '#7fd4c1', '#9ab4ff', '#7fd4c1', '#ffd36b', '#9ab4ff'];
    for (let i = 0; i < 6; i++) {
      const y0 = 18 - i * 3, x0 = 0.08 + (i % 3) * 0.06, len = 0.25 + ((i * 37) % 5) * 0.06;
      const a1 = up(iso(gx + 0.15 + x0 + 0.05, gy + 0.3), h + y0), a2 = up(iso(gx + 0.15 + x0 + 0.05 + len, gy + 0.3), h + y0);
      ctx.strokeStyle = cols[i]; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(a1.x, a1.y); ctx.lineTo(a2.x, a2.y); ctx.stroke();
    }
  }
}
// 代表の机：ウォールナットの天板と側面、金の縁取り、前面に金の飾り線
function drawBossDesk(gx, gy, w, d, h) {
  box(ctx, gx, gy, w, d, h, '#6b4429', '#4e301c', '#3f2616', 'rgba(20,10,0,.6)');
  const t = (x, y) => up(iso(gx + x, gy + y), h);
  ctx.strokeStyle = '#e2b443'; ctx.lineWidth = 1.6; ctx.lineJoin = 'round';                 // 天板のふち
  ctx.beginPath(); [t(0, 0), t(w, 0), t(w, d), t(0, d)].forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)); ctx.closePath(); ctx.stroke();
  const fl = (x, y, z) => up(iso(gx + x, gy + y), z);
  ctx.strokeStyle = 'rgba(226,180,67,.85)'; ctx.lineWidth = 1.2;                             // 側面の飾り（引き出しの線と取っ手）
  ctx.beginPath(); const a = fl(0, d, h * 0.25), b = fl(w, d, h * 0.25); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
  const e = fl(w, 0, h * 0.25), f = fl(w, d, h * 0.25); ctx.moveTo(e.x, e.y); ctx.lineTo(f.x, f.y); ctx.stroke();
  [0.3, 0.7].forEach(k => { const q = fl(w * k, d, h * 0.6); ctx.fillStyle = '#e2b443'; ctx.fillRect(q.x - 3, q.y - 1, 6, 2); });
  [0.35, 0.75].forEach(k => { const q = fl(w, d * k, h * 0.6); ctx.fillStyle = '#e2b443'; ctx.fillRect(q.x - 3, q.y - 1, 6, 2); });
}
// 代表の席の下の敷物（えんじ色に金の縁）
function bossRugDrawable() {
  const c = BY.chibishiba, [cx, cy] = c.desk;
  return { depth: -50, draw: () => {
    const P = [iso(cx - 1.7, cy - 1.75), iso(cx + 1.45, cy - 1.75), iso(cx + 1.45, cy + 1.15), iso(cx - 1.7, cy + 1.15)];
    poly(ctx, P, '#5a1f2b', 'rgba(226,180,67,.9)', 2);
    const Q = [iso(cx - 1.5, cy - 1.55), iso(cx + 1.25, cy - 1.55), iso(cx + 1.25, cy + 0.95), iso(cx - 1.5, cy + 0.95)];
    poly(ctx, Q, null, 'rgba(226,180,67,.45)', 1);
  } };
}
// 机の上の小物（役割ごと）。机の右手前に、少し大きめに置く
function drawDeskProp(c, gx, gy, w, d, h) {
  const at = (x, y) => up(iso(gx + x, gy + y), h);
  const flat = (x, y, fw, fd, fill, stroke) => poly(ctx, [at(x, y), at(x + fw, y), at(x + fw, y + fd), at(x, y + fd)], fill, stroke, 1);
  const px = (p, f) => { ctx.save(); ctx.translate(Math.round(p.x), Math.round(p.y)); ctx.scale(1.3, 1.3); const r = (col, x, y, ww, hh) => { ctx.fillStyle = col; ctx.fillRect(x, y, ww, hh); }; f(r); ctx.restore(); };
  switch (c.id) {
    case 'chibishiba': { // 金のスタンドの緑ランプ、万年筆、小さな盆栽
      px(at(1.95, 0.3), r => {
        r('#b8902a', -5, -1, 10, 2); r('#e2b443', -1, -16, 2, 16);
        ctx.fillStyle = '#1f6b4e'; ctx.beginPath(); ctx.ellipse(0, -17, 8, 3.5, 0, Math.PI, 0); ctx.fill(); r('#1f6b4e', -8, -17, 16, 2);
        r('#e2b443', -8, -15, 16, 1);
      });
      px(at(0.55, 1.05), r => { r('#e2b443', -6, -1, 12, 2); r('#1b1b1b', -5, -4, 9, 2); r('#e2b443', 3, -4, 2, 2); });
      px(at(0.35, 0.4), r => {
        r('#3a2a20', -5, -4, 10, 4); r('#6b4429', -5, -4, 10, 1);
        ctx.fillStyle = '#2f7a4a'; ctx.beginPath(); ctx.ellipse(-2, -9, 5, 3, 0, 0, 7); ctx.fill(); ctx.beginPath(); ctx.ellipse(3, -11, 4, 2.6, 0, 0, 7); ctx.fill();
        r('#5b3a1e', -1, -8, 2, 4);
      });
      break;
    }
    case 'rascalulu': { // 新聞と封筒
      flat(0.85, 0.35, 0.55, 0.42, '#f7f3ea', 'rgba(90,70,50,.55)');
      px(at(1.12, 0.56), r => { r('#24304f', -6, -3, 7, 2); r('#9aa3b5', -6, 0, 10, 1); r('#9aa3b5', -5, 2, 8, 1); });
      px(at(1.5, 0.85), r => { r('#5b4126', -7, -5, 14, 10); r('#fffaf0', -6, -4, 12, 8); r('#e0b89a', -6, -4, 6, 1); r('#e0b89a', 0, -4, 6, 1); r('#e85a5a', -1, -1, 3, 3); });
      break;
    }
    case 'minitaku': { // 投稿ボタン
      px(at(1.3, 0.7), r => {
        ctx.fillStyle = '#2b3440'; ctx.beginPath(); ctx.ellipse(0, 0, 9, 4, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#e85a7a'; ctx.beginPath(); ctx.ellipse(0, -4, 7, 3.5, 0, 0, 7); ctx.fill(); r('#e85a7a', -7, -4, 14, 3);
        ctx.fillStyle = '#ffb3c4'; ctx.beginPath(); ctx.ellipse(-2, -5.5, 3, 1.2, 0, 0, 7); ctx.fill();
        r('#fff', -10, 3, 20, 7); ctx.fillStyle = '#c23a5c'; ctx.font = 'bold 6px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('投稿', 0, 9); ctx.textAlign = 'left';
      });
      break;
    }
    case 'claude': { // マグカップ（ノートパソコンは drawLaptop）
      px(at(1.45, 0.8), r => {
        r('#f4f6f8', -4, -9, 8, 9); r('#d97a3a', -4, -6, 8, 2);
        ctx.strokeStyle = '#c5ccd5'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(5, -5, 2.5, -1.4, 1.4); ctx.stroke();
        ctx.fillStyle = '#6b4a2a'; ctx.beginPath(); ctx.ellipse(0, -9, 4, 1.5, 0, 0, 7); ctx.fill();
      });
      break;
    }
    case 'obsidian': { // 資料ファイルと本
      px(at(1.05, 0.45), r => { [['#7550c8', 0], ['#4a7b8f', 5], ['#c96f4a', 10]].forEach(([col, x]) => { r('#2d2340', x - 9, -17, 5, 17); r(col, x - 8, -16, 3, 15); r('#fff', x - 8, -12, 3, 3); }); });
      flat(1.15, 0.6, 0.42, 0.3, '#8f4a5f', 'rgba(60,30,40,.6)');
      flat(1.17, 0.62, 0.38, 0.26, '#a85a72', null);
      break;
    }
    case 'chappy': { // 相談メモとペン
      flat(0.95, 0.4, 0.55, 0.5, '#ffe98a', 'rgba(150,120,30,.6)');
      px(at(1.22, 0.65), r => { r('#9a7d22', -6, -3, 10, 1); r('#9a7d22', -6, 0, 8, 1); r('#9a7d22', -6, 3, 9, 1); r('#e8873a', -8, -6, 3, 3);
        ctx.strokeStyle = '#24304f'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(6, -6); ctx.lineTo(12, 1); ctx.stroke(); });
      break;
    }
    case 'gemini': { // 調査資料と虫眼鏡
      flat(0.85, 0.35, 0.5, 0.45, '#ffffff', 'rgba(106,110,232,.6)');
      px(at(1.1, 0.57), r => { r('#6a6ee8', -6, -4, 9, 2); r('#9ab4ff', -5, 2, 2, 3); r('#6a6ee8', -2, 0, 2, 5); r('#e8873a', 1, 1, 2, 4); });
      px(at(1.5, 0.85), r => {
        ctx.strokeStyle = '#5b4126'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(3, 1); ctx.lineTo(10, 4); ctx.stroke();
        ctx.fillStyle = 'rgba(180,220,255,.8)'; ctx.strokeStyle = '#6a6ee8'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(-2, -1, 6, 4, 0, 0, 7); ctx.fill(); ctx.stroke();
      });
      break;
    }
  }
}
// 椅子。背もたれは座っている人より先に、ひじ掛けは人のあとに描く（座って見えるように）
const chairColor = c => c.color;
function chairDrawable(c) {
  const [sx, sy] = seatOf(c);
  return { depth: sx + sy - 0.3, draw: () => {
    const p = iso(sx, sy), col = chairColor(c);
    ctx.fillStyle = 'rgba(45,53,66,.45)'; ctx.beginPath(); ctx.ellipse(p.x, p.y, 14, 5, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#2d3542'; ctx.fillRect(p.x - 2, p.y - 14, 4, 14);                                   // 脚
    [-10, 10].forEach(dx => ctx.fillRect(p.x + dx - 2, p.y - 2, 4, 3));
    const seat = [iso(sx - 0.38, sy - 0.38), iso(sx + 0.38, sy - 0.38), iso(sx + 0.38, sy + 0.38), iso(sx - 0.38, sy + 0.38)];
    poly(ctx, seat.map(q => up(q, 15)), col, '#2d3542', 1);                                                // 座面
    const boss = c.id === 'chibishiba';
    const b = iso(sx - 0.34, sy - 0.34), bw = boss ? 56 : 50, bh = boss ? 60 : 44, top = boss ? 78 : 60;
    ctx.fillStyle = '#2d3542'; roundRect(ctx, b.x - bw / 2 - 2, b.y - top - 2, bw + 4, bh + 4, 9); ctx.fill();  // 背もたれ
    ctx.fillStyle = col; roundRect(ctx, b.x - bw / 2, b.y - top, bw, bh, boss ? 12 : 8); ctx.fill();
    if (boss) { // 革のふくらみと金の鋲
      ctx.strokeStyle = '#e2b443'; ctx.lineWidth = 1.5; roundRect(ctx, b.x - bw / 2 + 2, b.y - top + 2, bw - 4, bh - 4, 10); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.08)'; [0, 1, 2].forEach(i => { roundRect(ctx, b.x - bw / 2 + 7, b.y - top + 8 + i * 15, bw - 14, 11, 5); ctx.fill(); });
      ctx.fillStyle = '#e2b443'; [-1, 0, 1].forEach(i => [0, 1].forEach(j => { ctx.beginPath(); ctx.arc(b.x + i * 14, b.y - top + 19 + j * 15, 1.4, 0, 7); ctx.fill(); }));
    } else { ctx.fillStyle = 'rgba(255,255,255,.18)'; roundRect(ctx, b.x - bw / 2 + 5, b.y - 56, bw - 10, 8, 4); ctx.fill(); }
    ctx.fillStyle = '#2d3542'; ctx.fillRect(b.x - 2, b.y - 16, 4, 6);
  } };
}
function chairArmsDrawable(c) {
  const [sx, sy] = seatOf(c);
  return { depth: sx + sy + 0.02, draw: () => {
    const p = iso(sx, sy), img = sprites[c.id];
    const half = Math.max(22, Math.round((img.naturalWidth || 40) * SPR * 0.5) + 2);
    [-1, 1].forEach(s => {
      const x = p.x + s * half;
      ctx.fillStyle = '#2d3542'; ctx.fillRect(x - 1.5, p.y - 24, 3, 10);                                 // ひじ掛けの支え
      ctx.fillStyle = '#2d3542'; roundRect(ctx, x - 7, p.y - 29, 14, 6, 3); ctx.fill();
      ctx.fillStyle = chairColor(c); roundRect(ctx, x - 6, p.y - 28, 12, 4, 2); ctx.fill();
    });
  } };
}
const isNightEmpty = t0 => { const t = sceneT(t0); return t.min >= hm(1, 0) && t.min < hm(7, 0); };
// 在席・離席の状態（名札の点の色と、名前の下の小さな札に出す）
function presenceOf(a) {
  if (!a.visible || a.alpha < 0.5 || a.leaving) return (a.errand || a.borrowed) ? { k: 'away', label: '外出中', col: '#f0a040' } : { k: 'off', label: '不在', col: '#7b879c' };
  if (a.pose === 'nap' && !a.path.length) return { k: 'rest', label: '休憩中', col: '#9ab4ff' };
  if (atHome(a)) return { k: 'in', label: a.c.role || '在席', col: '#3ddc97' };
  const w = a.c.id === 'rascalulu' ? museWorkNow(jst(nowMs())) : null;
  return { k: 'away', label: w ? '作業で離席' : awayLabel(a), col: '#f0a040' };
}
// 席を離れているときに、なにをしているか（名札の下に出す）
function awayLabel(a) {
  const k = String(a.key || '');
  if (a.errand || a.borrowed) return '用事中';
  if (k.startsWith('party-')) { const sp = specialOf(sceneT(jst(nowMs()))); return sp ? sp.title.replace(/^週末の|^週はじめの/, '') : 'イベント中'; }
  if (k === 'meet') return '会議中';
  if (k === 'lunch') return 'お昼ごはん';
  if (k.startsWith('snack')) return 'おやつ配り';
  if (k.startsWith('news')) return '朝刊の配達';
  if (a.arriving) return '出社中';
  if (k === 'seat' || k === 'archive') return '戻る途中';
  return '離席中';
}
let hovered = null, hoverUntil = 0; // ホバー（スマホはタップ）で強調するキャラ
function plates(now) {
  if (hovered && hoverUntil && now > hoverUntil) hovered = null;
  const fs = Math.max(12.5, 13 / scale); // 画面の上で13px以上
  ctx.font = `bold ${fs}px sans-serif`;
  for (const a of actors) {
    const img = sprites[a.c.id];
    a.plateH = 0; a.plateHit = null;
    if (!img.naturalWidth) continue;
    const standHome = a.c.id === 'obsidian';
    const sp = iso(...homeOf(a.c));
    const hy = sp.y + (standHome ? 0 : SIT_SINK) - Math.round(img.naturalHeight * SPR) - 6;  // ふだんの居場所の頭の上（固定）
    const hov = a === hovered;
    const st = presenceOf(a);
    const text = a.c.name;
    const dotR = fs * 0.32;
    const w = ctx.measureText(text).width + 14 + dotR * 2 + 5, h = fs * 1.6;
    // キャラの上は名前だけ（v11）。役割・担当・状態は下のメンバー一覧と説明カードに書く。在席かどうかは名前の前の点の色
    const x = Math.max(2, Math.min(SW - w - 2, sp.x - w / 2)), y = hy - h + 2;
    const here = atHome(a) || (a.visible && dist([a.x, a.y], homeOf(a.c)) < 0.15);
    ctx.save();
    ctx.globalAlpha = here || hov ? 1 : 0.72; // 席を離れている間は少し薄く
    ctx.fillStyle = hov ? '#2cc9b5' : 'rgba(9,16,31,.92)';
    ctx.strokeStyle = hov ? '#8eeee0' : 'rgba(44,201,181,.75)'; ctx.lineWidth = 1.5;
    roundRect(ctx, x, y, w, h, h / 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = st.col; ctx.beginPath(); ctx.arc(x + 8 + dotR, y + h / 2, dotR, 0, 7); ctx.fill();   // 在席の点
    ctx.fillStyle = hov ? '#062320' : '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + (w + dotR * 2 + 5) / 2, y + h / 2 + 0.5);
    ctx.restore();
    a.plateHit = { x0: x, x1: x + w, y0: y, y1: y + h };
    if (here) a.plateH = h + 4; // 吹き出しはラベルの上に
  }
}
// ポインターの位置にいるキャラを探す（いちばん手前の人）
function actorAt(lx, ly) {
  let best = null;
  for (const a of actors) {
    const b = a.hit; if (!b || !a.visible || a.alpha < 0.5) continue;
    if (lx >= b.x0 && lx <= b.x1 && ly >= b.y0 && ly <= b.y1 && (!best || a.x + a.y > best.x + best.y)) best = a;
  }
  if (!best) for (const a of actors) { const b = a.plateHit; if (b && lx >= b.x0 && lx <= b.x1 && ly >= b.y0 && ly <= b.y1) best = a; }
  return best;
}
function toLogical(ev) {
  const r = canvas.getBoundingClientRect();
  return [(ev.clientX - r.left) / r.width * SW, (ev.clientY - r.top) / r.height * SH];
}
canvas.addEventListener('pointermove', ev => {
  if (ev.pointerType === 'touch') return;
  const a = actorAt(...toLogical(ev));
  hovered = a; hoverUntil = 0;
  canvas.style.cursor = a ? 'pointer' : '';
});
canvas.addEventListener('pointerleave', () => { hovered = null; canvas.style.cursor = ''; });
canvas.addEventListener('click', ev => { const a = actorAt(...toLogical(ev)); if (a) openCard(a.c.id); });
canvas.addEventListener('dblclick', ev => { const a = actorAt(...toLogical(ev)); if (a && canPet(a.c.id)) petChar(a.c.id); }); // ダブルクリックでなでる（人間のキャラはなでない）
canvas.addEventListener('pointerdown', ev => {
  if (ev.pointerType !== 'touch') return;
  const a = actorAt(...toLogical(ev));
  hovered = a && a !== hovered ? a : null; hoverUntil = performance.now() + 4000;
});
function staticDrawables(t) {
  const list = [];
  // 会議テーブル
  list.push({ depth: MEET_C[0] + MEET_C[1], draw: () => {
    prismSD(ctx, MEET_S - 1.3, MEET_S + 1.3, -4.9, 4.9, 15, '#e9edf2', '#9aa6b8');
    if (performance.now() < effects.cakeUntil || state.events.some(e => e.type === 'milestone' && e.at && jst(Date.parse(e.at)).ymd === t.ymd)) {
      const p = iso(MEET_C[0], MEET_C[1]);
      ctx.fillStyle = '#fff'; ctx.fillRect(p.x - 9, p.y - 26, 18, 10); ctx.fillStyle = '#f39ab0'; ctx.fillRect(p.x - 9, p.y - 28, 18, 4);
      ctx.fillStyle = '#e33'; ctx.beginPath(); ctx.arc(p.x, p.y - 31, 2.5, 0, 7); ctx.fill();
    }
  } });
  // ソファとローテーブル（休憩室）
  list.push({ depth: 0.6 + 20.8, draw: () => {
    box(ctx, 0.1, 18.75, 0.35, 4.2, 26, '#2a8a80', '#1f6f68', '#1a625c');
    box(ctx, 0.35, 18.75, 0.85, 4.2, 12, '#33a195', '#26817a', '#21736d');
  } });
  list.push({ depth: 4.1 + 20.85, draw: () => box(ctx, 3.75, 20.4, 0.7, 0.9, 9, '#e9edf2', '#b9c2cf', '#a7b1c0') });
  // 観葉植物
  PLANTS.forEach(([x, y]) => list.push({ depth: x + y, draw: () => {
    box(ctx, x - 0.2, y - 0.2, 0.4, 0.4, 10, '#c96f4a', '#a8573a', '#984a30');
    const p = iso(x, y); ctx.fillStyle = '#4f9a4f';
    [[0, -24, 8], [-6, -18, 6], [6, -18, 6]].forEach(([dx, dy, r]) => { ctx.beginPath(); ctx.arc(p.x + dx, p.y + dy, r, 0, 7); ctx.fill(); });
  } }));
  // コピー機（資料室の手前）
  list.push({ depth: COPIER[0] + COPIER[1], draw: () => {
    box(ctx, COPIER[0] - 0.4, COPIER[1] - 0.4, 0.8, 0.8, 22, '#e9edf2', '#c9d0d9', '#b7bfca');
    const p = iso(COPIER[0], COPIER[1]); ctx.fillStyle = '#5cc28a'; ctx.fillRect(p.x + 4, p.y - 24, 4, 2);
  } });
  // ウォーターサーバー（休憩室）
  list.push({ depth: 4.2 + 18.8, draw: () => {
    box(ctx, 3.9, 18.5, 0.55, 0.55, 26, '#f4f6f8', '#d6dce3', '#c5ccd5');
    const p = iso(4.175, 18.775); ctx.fillStyle = 'rgba(120,190,240,.85)'; ctx.beginPath(); ctx.ellipse(p.x, p.y - 33, 6, 8, 0, 0, 7); ctx.fill();
  } });
  // 承認待ちの棚（v10）：未着手の依頼書は、たくみの承認（「依頼書確認して」）が出るまでここに置く。上に件数の札
  list.push({ depth: PENDING_BOX[0] + PENDING_BOX[2] + PENDING_BOX[1] + PENDING_BOX[3], draw: () => {
    const [bx, by, bw, bd] = PENDING_BOX, H = 22, n = pendingCount();
    box(ctx, bx, by, bw, bd, H, '#d8b98c', '#b08f63', '#9c7d55');
    for (let i = 0; i < Math.min(n, 6); i++) { // 置いてある依頼書（6枚まで重ねる）
      const h = H + 1 + i * 2.2, x0 = bx + 0.14, x1 = bx + bw - 0.14, y0 = by + 0.3 + (i % 2) * 0.06, y1 = by + bd - 0.3;
      poly(ctx, [up(iso(x0, y0), h), up(iso(x1, y0), h), up(iso(x1, y1), h), up(iso(x0, y1), h)], i % 2 ? '#f4f1ea' : '#ffffff', 'rgba(60,40,20,.35)');
    }
    const p = up(iso(bx + bw / 2, by + bd / 2), H + 26), fs = Math.max(12, 12.5 / scale), text = `承認待ち ${n}件`;
    ctx.font = `bold ${fs}px sans-serif`;
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(9,16,31,.88)'; ctx.strokeStyle = 'rgba(232,135,58,.85)'; ctx.lineWidth = 1.2;
    roundRect(ctx, p.x - w / 2, p.y - fs * 0.8, w, fs * 1.55, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffd39a'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, p.x, p.y - fs * 0.05);
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  } });
  // 資料室の書類棚（トロフィー置き場）
  list.push({ depth: 27.0 + 4.6, draw: () => {
    box(ctx, 25.25, 4.25, 3.6, 0.7, 34, '#3a5688', '#2c4370', '#263a62');
    const n = Math.min(state.trophies || 0, 12);
    for (let i = 0; i < n; i++) {
      const p = iso(25.5 + i * 0.28, 4.6);
      ctx.fillStyle = '#e8b923'; ctx.fillRect(p.x - 3, p.y - 34 - 10, 6, 6); ctx.fillRect(p.x - 1, p.y - 34 - 4, 2, 3); ctx.fillRect(p.x - 3, p.y - 34 - 2, 6, 2);
    }
    if ((state.trophies || 0) > 12) { const p = iso(28.7, 4.6); ctx.fillStyle = '#ffe08a'; ctx.font = 'bold 9px sans-serif'; ctx.fillText(`×${state.trophies}`, p.x, p.y - 38); }
  } });
  // 玄関のドアと玄関マット
  list.push({ depth: 29 + 21.1 - 0.5, draw: () => poly(ctx, [iso(28.3, 20.3), iso(29.8, 20.3), iso(29.8, 21.9), iso(28.3, 21.9)], '#1f6f68', 'rgba(44,201,181,.5)') });
  list.push({ depth: 30 + 21.1 + 0.6, draw: () => {
    const a = iso(30, 20.2), b = iso(30, 22.0);
    poly(ctx, [a, b, up(b, 66), up(a, 66)], '#2c4370', '#16213a', 1.5);
    poly(ctx, [iso(30, 20.4), iso(30, 21.8), up(iso(30, 21.8), 60), up(iso(30, 20.4), 60)], '#3a5688');
    const k = iso(30, 20.65); ctx.fillStyle = '#e8c35a'; ctx.beginPath(); ctx.arc(k.x, k.y - 30, 2, 0, 7); ctx.fill();
  } });
  const deco = decorOf(t), wk = weatherKey();
  if (wk === 'rain') list.push({ depth: 29.0 + 22.9, draw: () => {
    box(ctx, 28.8, 22.7, 0.4, 0.4, 12, '#4a7b8f', '#3a6577', '#30586a');
    const p = iso(29.0, 22.9); ctx.strokeStyle = '#e66'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(p.x, p.y - 12); ctx.lineTo(p.x + 2, p.y - 26); ctx.stroke();
  } });
  if (deco === 'xmas') list.push({ depth: 23.0 + 1.2, draw: () => {
    const p = iso(22.8, 1.0);
    ctx.fillStyle = '#7a5232'; ctx.fillRect(p.x - 2, p.y - 8, 4, 8);
    ctx.fillStyle = '#2f7d4a';
    [[0, -46, 7], [0, -36, 11], [0, -24, 15]].forEach(([dx, dy, r]) => { ctx.beginPath(); ctx.moveTo(p.x + dx, p.y + dy - r); ctx.lineTo(p.x + dx + r, p.y + dy + 6); ctx.lineTo(p.x + dx - r, p.y + dy + 6); ctx.closePath(); ctx.fill(); });
    ctx.fillStyle = '#ffd95a'; ctx.beginPath(); ctx.arc(p.x, p.y - 54, 3, 0, 7); ctx.fill();
    [['#e33', -6, -30], ['#39f', 5, -22], ['#fc3', -8, -16], ['#e33', 7, -36]].forEach(([col, dx, dy]) => { ctx.fillStyle = col; ctx.beginPath(); ctx.arc(p.x + dx, p.y + dy, 2, 0, 7); ctx.fill(); });
  } });
  if (deco === 'newyear') [[29.5, 19.5], [29.5, 22.75]].forEach(([x, y]) => list.push({ depth: x + y, draw: () => {
    const p = iso(x, y); ctx.fillStyle = '#3f8a4a';
    [-4, 0, 4].forEach((dx, i) => ctx.fillRect(p.x + dx - 1.5, p.y - 28 + i * 3, 3, 26 - i * 3));
    ctx.fillStyle = '#c96f4a'; ctx.fillRect(p.x - 7, p.y - 6, 14, 6);
  } }));
  if (deco === 'halloween') list.push({ depth: 28.25 + 19.5, draw: () => { const p = iso(28.25, 19.5); ctx.fillStyle = '#f08a24'; ctx.beginPath(); ctx.ellipse(p.x, p.y - 6, 8, 6, 0, 0, 7); ctx.fill(); ctx.fillStyle = '#3a2a00'; ctx.fillRect(p.x - 4, p.y - 8, 2, 2); ctx.fillRect(p.x + 2, p.y - 8, 2, 2); } });
  if (deco === 'tanabata') list.push({ depth: 5.5 + 18.25, draw: () => { const p = iso(5.5, 18.25); ctx.fillStyle = '#5a9a4a'; ctx.fillRect(p.x - 1.5, p.y - 60, 3, 60); ['#f6c', '#6cf', '#fc6'].forEach((col, i) => { ctx.fillStyle = col; ctx.fillRect(p.x + (i % 2 ? 4 : -10), p.y - 50 + i * 12, 5, 9); }); } });
  return list;
}

function actorDrawable(a, now) {
  const onSofa = a.pose === 'sofa' && !a.path.length;
  return { depth: a.x + a.y + (onSofa ? 2 : 0), draw: () => { // ソファに座る人は、ソファの上に描く
    const img = sprites[a.c.id];
    if (!img.complete || !img.naturalWidth || a.alpha <= 0) return;
    const p = iso(a.x, a.y);
    const moving = a.path.length > 0;
    let dy = 0;
    if (moving && !reduceMotion) dy -= Math.abs(Math.sin(a.walkPhase)) * 3;
    const ht = (now - a.hopStart) / 1000;
    if (ht >= 0 && ht < 1.35 && !reduceMotion) dy -= Math.abs(Math.sin(ht / 0.45 * Math.PI)) * 12;
    const wt = (now - (a.wiggleStart || -1e9)) / 1000; // 席で小さく体を動かす（1回だけ）
    if (wt >= 0 && wt < 0.5 && !reduceMotion) dy -= Math.sin(wt / 0.5 * Math.PI) * 4;
    if (!moving && a.pose !== 'nap' && !reduceMotion) {
      const ph = a.c.desk[0] * 1.7 + a.c.desk[1];
      dy -= Math.round((Math.sin(now / 560 + ph) + 1) * 0.6);          // ゆっくりした呼吸（約3.5秒）
      if (a.pose === 'sit' && Math.sin(now / 2300 + ph) > 0.25) dy -= Math.floor(now / 150 + ph) % 2; // ときどきタイピング
    }
    const w = Math.round(img.naturalWidth * SPR), h = Math.round(img.naturalHeight * SPR);
    const sofa = a.pose === 'sofa' && !moving;
    const seated = isSeated(a) || sofa;
    if (seated) dy += sofa ? 2 : SIT_SINK; // ソファは、下の座面の手前で脚を隠す
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, a.alpha));
    if (!seated) { ctx.fillStyle = 'rgba(60,40,20,.18)'; ctx.beginPath(); ctx.ellipse(p.x, p.y, w * 0.3, 4, 0, 0, 7); ctx.fill(); }
    if (a === hovered) { ctx.strokeStyle = '#2cc9b5'; ctx.lineWidth = 2.5; ctx.beginPath(); ctx.ellipse(p.x, p.y, w * 0.42, 7, 0, 0, 7); ctx.stroke(); }
    ctx.imageSmoothingEnabled = false;
    ctx.translate(Math.round(p.x), Math.round(p.y + dy));
    if (a.pose === 'nap' && !moving) { ctx.rotate(-Math.PI / 2 * 0.9); ctx.translate(h * 0.15, w * 0.2); }
    if (a.face < 0) ctx.scale(-1, 1);
    ctx.drawImage(img, -Math.round(w / 2), -h, w, h);
    ctx.restore();
    if (sofa) { // ソファの座面の手前（と座面のふち）を体の上に重ねて、脚を隠す＝座って見える
      const y0 = Math.max(18.75, a.y - 0.5), y1 = Math.min(22.95, a.y + 0.5), X = 1.2, Hs = 12;
      ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, a.alpha));
      poly(ctx, [up(iso(1.0, y0), Hs), up(iso(X, y0), Hs), up(iso(X, y1), Hs), up(iso(1.0, y1), Hs)], '#33a195');
      poly(ctx, [iso(X, y0), iso(X, y1), up(iso(X, y1), Hs), up(iso(X, y0), Hs)], '#21736d');
      ctx.restore();
    }
    if (a.carry && a.alpha > 0.5) drawCarry(a.carry, Math.round(p.x + (a.face < 0 ? -1 : 1) * w * 0.28), Math.round(p.y + dy - h * 0.42));
    a.headY = p.y + dy - (a.pose === 'nap' && !moving ? w * 0.6 : h) - 4;
    a.headX = p.x;
    a.hit = { x0: p.x - w * 0.4, x1: p.x + w * 0.4, y0: p.y + dy - h, y1: p.y + 4 };
  } };
}

function drawBubbles(now) {
  const fs = Math.max(11, 12 / scale); // 吹き出しの文字も画面の上で12px以上
  ctx.font = `bold ${fs}px sans-serif`;
  const bubbleRects = []; // 吹き出しどうしも重ねない（v11）
  // 手前（画面の下）の人から置く
  const order = [...actors].sort((p, q) => (q.headY || 0) - (p.headY || 0));
  for (const a of order) {
    if (a.pose === 'nap' && !a.path.length && a.visible && a.alpha > 0.5) {
      const z = (now / 600) % 3;
      ctx.fillStyle = 'rgba(90,110,200,.85)'; ctx.font = `bold ${fs}px sans-serif`;
      ctx.fillText('Z'.repeat(1 + Math.floor(z)), (a.headX || 0) + 14, (a.headY || 0) - (a.plateH || 0) - 2 - z * 3);
    }
    if (!a.bubble || now > a.bubble.until || !a.visible || a.alpha < 0.3) { if (a.bubble && now > a.bubble.until) a.bubble = null; continue; }
    const text = a.bubble.text;
    const maxW = Math.max(140, 175 / Math.max(scale, 0.6));
    const lines = wrap(text, maxW);
    const lw = Math.max(...lines.map(l => ctx.measureText(l).width)) + 14;
    const lh = fs * 1.4, bh = lines.length * lh + 8;
    let x = (a.headX || 0) - lw / 2, y = (a.headY || 0) - (a.plateH || 0) - bh - 8;
    x = Math.max(4, Math.min(SW - lw - 4, x));
    // ほかの人の名札と、先に置いた吹き出しに重なるときは、その上へよける（4回まで）。上に場所がなければ横へずらす
    const hitAt = (x, y) => actors.find(o => o !== a && o.plateHit && x < o.plateHit.x1 && x + lw > o.plateHit.x0 && y < o.plateHit.y1 && y + bh + 7 > o.plateHit.y0)?.plateHit
      || bubbleRects.find(r => x < r.x1 + 4 && x + lw > r.x0 - 4 && y < r.y1 + 4 && y + bh + 7 > r.y0 - 4);
    for (let k = 0; k < 4; k++) { const h = hitAt(x, y); if (!h) break; y = h.y0 - bh - 9; }
    if (y < 4 || hitAt(x, Math.max(4, y))) { // 上が詰まっているとき：元の高さで、左右の空いている方へ
      const y0 = Math.max(4, (a.headY || 0) - (a.plateH || 0) - bh - 8);
      const cands = [];
      for (let d = 1; d <= 6; d++) for (const sgn of [1, -1]) cands.push(Math.max(4, Math.min(SW - lw - 4, x + sgn * d * 40)));
      const nx = cands.find(cx => !hitAt(cx, y0));
      if (nx != null) { x = nx; y = y0; }
    }
    y = Math.max(4, y);
    if (bubbleRects.some(r => x < r.x1 + 2 && x + lw > r.x0 - 2 && y < r.y1 + 2 && y + bh + 7 > r.y0 - 2)) continue; // どこにも置けないときは、奥の人の吹き出しをその間だけ出さない（言葉はAIチャットに残る）
    bubbleRects.push({ x0: x, x1: x + lw, y0: y, y1: y + bh + 7 });
    if (qs.has('debug')) window.__bubbles = bubbleRects; // 確かめ用
    ctx.fillStyle = '#fff'; ctx.strokeStyle = 'rgba(36,48,79,.35)'; ctx.lineWidth = 1;
    roundRect(ctx, x, y, lw, bh, 8); ctx.fill(); ctx.stroke();
    ctx.beginPath(); const tx = Math.max(x + 10, Math.min(x + lw - 10, a.headX || 0));
    ctx.moveTo(tx - 5, y + bh - 0.5); ctx.lineTo(tx + 5, y + bh - 0.5); ctx.lineTo(tx, y + bh + 7); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#24304f'; ctx.textBaseline = 'top';
    lines.forEach((l, i) => ctx.fillText(l, x + 7, y + 4 + i * lh + (lh - fs) / 2));
    ctx.textBaseline = 'alphabetic';
  }
}
// 日本語の折り返し（行頭に句読点・閉じかっこを置かない）
const NO_HEAD = '、。，．・：；！？!?）」』】〕〉》ー～…っゃゅょァィゥェォッャュョ';
function wrap(text, maxW) {
  const out = []; let line = '';
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxW && line) {
      if (NO_HEAD.includes(ch)) { line += ch; out.push(line); line = ''; continue; }
      out.push(line); line = ch;
    } else line += ch;
  }
  if (line) out.push(line);
  return out.slice(0, 3);
}

/* 手に持つもの（ドット絵ふうの小物） */
function drawCarry(kind, x, y) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(1.5, 1.5); // 小さすぎて見えないので1.5倍
  const r = (c, dx, dy, w, h) => { ctx.fillStyle = c; ctx.fillRect(dx, dy, w, h); };
  if (kind === 'paper') { r('#5b4126', -8, -6, 16, 12); r('#f7f3ea', -7, -5, 14, 10); r('#24304f', -5, -3, 7, 2); r('#9aa3b5', -5, 0, 10, 1); r('#9aa3b5', -5, 2, 8, 1); }
  else if (kind === 'letter') { r('#5b4126', -8, -5, 16, 11); r('#fffaf0', -7, -4, 14, 9); r('#e0b89a', -7, -4, 7, 1); r('#e0b89a', 0, -4, 7, 1); r('#e0b89a', -5, -3, 2, 1); r('#e0b89a', 3, -3, 2, 1); r('#e85a5a', -1, -1, 3, 3); }
  else if (kind === 'doc') { r('#5b4126', -7, -8, 14, 16); r('#ffffff', -6, -7, 12, 14); r('#6a6ee8', -6, -7, 12, 3); r('#9aa3b5', -4, -2, 8, 1); r('#9aa3b5', -4, 1, 8, 1); r('#9aa3b5', -4, 4, 5, 1); }
  else if (kind === 'cup') { r('#5b4126', -5, -5, 11, 11); r('#ffffff', -4, -4, 8, 9); r('#7a4a2a', -4, -4, 8, 2); r('#5b4126', 4, -2, 3, 1); r('#5b4126', 6, -2, 1, 4); r('#5b4126', 4, 1, 3, 1); }
  else if (kind === 'cake') { r('#5b4126', -10, -4, 20, 11); r('#ffffff', -9, -3, 18, 9); r('#f39ab0', -9, -5, 18, 3); r('#e33', -1, -9, 3, 3); r('#fff3c4', 0, -13, 1, 4); }
  ctx.restore();
}
function drawSigns(now) {
  const L = effects.signs;
  for (let i = L.length - 1; i >= 0; i--) {
    const s = L[i], k = (now - s.t0) / s.ms;
    if (k >= 1) { L.splice(i, 1); continue; }
    const p = iso(s.pos[0], s.pos[1]);
    const rise = reduceMotion ? 0 : Math.min(1, k * 4) * 14;
    const fs = Math.max(11, 10 / scale);
    ctx.save();
    ctx.globalAlpha = k > 0.8 ? (1 - k) / 0.2 : 1;
    ctx.font = `bold ${fs}px sans-serif`;
    const w = ctx.measureText(s.text).width + 14, h = fs * 1.7, x = p.x - w / 2, y = p.y - 92 - rise;
    ctx.fillStyle = s.color; roundRect(ctx, x, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.text, p.x, y + h / 2 + 0.5);
    ctx.restore();
  }
}
function burst(n) {
  if (reduceMotion) return;
  const cols = ['#e8873a', '#14a79a', '#f4b6c8', '#ffd95a', '#6a6ee8', '#2fb36b'];
  for (let i = 0; i < n; i++) effects.confetti.push({ x: Math.random() * SW, y: -10 - Math.random() * 120, vx: (Math.random() - 0.5) * 40, vy: 60 + Math.random() * 80, r: Math.random() * 6, c: cols[i % cols.length], life: 6 });
}
function drawConfetti(dt) {
  const L = effects.confetti;
  for (let i = L.length - 1; i >= 0; i--) {
    const p = L[i]; p.x += p.vx * dt; p.y += p.vy * dt; p.r += dt * 6; p.life -= dt;
    if (p.life <= 0 || p.y > SH + 10) { L.splice(i, 1); continue; }
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-3, -1.5, 6, 3); ctx.restore();
  }
}

/* 夜のくらさ（Claudeの机のまわりだけ明るい） */
const shade = document.createElement('canvas');
const shc = shade.getContext('2d');
function drawShade(t) {
  let alpha = 0, col = '4,8,20';
  // 夜も少し明るく（2026-12-15 たくみ「オフィス内も少し明るく」。みんな常駐なので）
  if (isNight(t)) alpha = 0.11;
  else if (lightMode !== 'auto') alpha = 0;
  else if (t.min >= hm(18, 30)) alpha = 0.10;
  else if (isDusk(t)) { alpha = 0.1; col = '230,120,40'; }
  else if (t.min < hm(7, 0)) alpha = 0.13;
  if (!alpha) return;
  if (shade.width !== canvas.width || shade.height !== canvas.height) { shade.width = canvas.width; shade.height = canvas.height; }
  shc.setTransform(1, 0, 0, 1, 0, 0); shc.clearRect(0, 0, shade.width, shade.height);
  base(shc);
  shc.globalCompositeOperation = 'source-over';
  shc.fillStyle = `rgba(${col},${alpha})`; shc.fillRect(0, 0, SW, SH);
  if (isDark(t)) {
    // 人のいるところ（机・ソファ・保管室）は暗さを抜く
    shc.globalCompositeOperation = 'destination-out';
    const holes = actors.filter(a => a.visible && a.alpha > 0.5).map(a => iso(a.x, a.y));
    holes.forEach(p => {
      const g = shc.createRadialGradient(p.x, p.y - 30, 8, p.x, p.y - 30, 95);
      g.addColorStop(0, 'rgba(0,0,0,.85)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      shc.fillStyle = g; shc.beginPath(); shc.arc(p.x, p.y - 30, 95, 0, 7); shc.fill();
    });
    shc.globalCompositeOperation = 'source-over';
  }
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(shade, 0, 0);
  if (isDark(t)) { // 間接照明：壁ぎわと休憩室に、暖かい色をうすく
    ctx.globalCompositeOperation = 'lighter';
    base(ctx);
    const warm = (x, y, r, a) => { const p = iso(x, y); const g = ctx.createRadialGradient(p.x, p.y, 4, p.x, p.y, r); g.addColorStop(0, `rgba(255,170,90,${a})`); g.addColorStop(1, 'rgba(255,170,90,0)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); };
    warm(2.2, 17.2, 120, 0.13); warm(21.8, 4.2, 110, 0.10); warm(14, 1.0, 150, 0.08); warm(1.0, 10, 140, 0.07); warm(13.6, 9.6, 90, 0.06);
  }
  ctx.restore();
}

/* ---------- 毎フレーム ---------- */
let lastFrame = performance.now(), lastTickMin = null, idleAt = performance.now() + 6000;
let view3d = false; // 3D表示に切り替えているか（view-switch.js が決める）
function step(a, dt) {
  if (!a.path.length) return;
  const tgt = a.path[0];
  const dx = tgt[0] - a.x, dy = tgt[1] - a.y, dd = Math.hypot(dx, dy);
  const sp = 3.0 * Math.min(SPEED, 4) * PACE * dt;
  const sx = (dx - dy); if (Math.abs(sx) > 0.01) a.face = sx >= 0 ? 1 : -1;
  a.walkPhase += dt * 11;
  if (dd <= sp) { a.x = tgt[0]; a.y = tgt[1]; a.path.shift(); }
  else { a.x += dx / dd * sp; a.y += dy / dd * sp; }
  // 玄関を出入りするときは薄くなる
  const dDoor = a.x - DOOR_IN[0];
  if (a.x > DOOR_IN[0] - 0.01 && a.y > 12) a.alpha = Math.max(0, Math.min(1, 1 - dDoor / (DOOR_OUT[0] - DOOR_IN[0])));
  else a.alpha = Math.min(1, a.alpha + dt * 2);
  if (!a.path.length) {
    if (a.leaving) { a.visible = false; a.alpha = 0; a.leaving = false; }
    a.face = 1;
    arrive(a);
  }
}

function tick(t, initial) {
  for (const a of actors) {
    if (a.busy) continue;
    const d = desired(a.c, sceneT(t), t);
    if (initial) {
      a.x = d.pos[0]; a.y = d.pos[1]; a.visible = d.visible; a.alpha = d.visible ? 1 : 0; a.key = d.key; a.pose = d.pose; a.path = [];
      continue;
    }
    if (d.key !== a.key) {
      a.key = d.key; a.pose = d.pose;
      if (!d.visible && !a.visible) continue;
      routeTo(a, d.pos, { visible: d.visible });
    }
  }
  // 時刻で起きる出来事（分が変わったとき）
  if (initial) { lastTickMin = Math.floor(sceneT(t).min); return; }
  const cur = Math.floor(sceneT(t).min); // 手動の朝・夜では、場面の時刻で出来事が起きる
  if (cur === lastTickMin) return;
  const prev = lastTickMin; lastTickMin = cur;
  // 手動の場面がひと回りして始めに戻ったときは、そのあいだの出来事を起こさない
  if (lightMode !== 'auto' && prev != null && Math.min((cur - prev + 1440) % 1440, (prev - cur + 1440) % 1440) > 5) return;
  const crossed = m => (prev < cur ? (m > prev && m <= cur) : (m > prev || m <= cur));
  if (crossed(hm(7, 55))) say(A.minitaku, pick(['おはよう！今日も押していこう', 'おはよう。ネタはもう温めてある']));
  if (crossed(hm(7, 57))) { say(A.chibishiba, `${greetingOf(t)}！`); }
  if (crossed(hm(8, 0))) say(A.rascalulu, pick(['朝刊取ってくる！', '未来を受け取りに行ってくる！']));
  if (crossed(hm(8, 1)) && present('rascalulu')) { hold(A.rascalulu, 'paper'); say(A.rascalulu, pick(['朝刊来たよ。{minitaku}に渡すね', '刷りたて、受け取った！'])); }
  if (crossed(hm(8, 2)) && present('rascalulu')) {
    hold(A.rascalulu, null);
    say(A.rascalulu, pick(linesFor('morning', 'rascalulu')));
    if (present('minitaku')) { hold(A.minitaku, 'paper'); setTimeout(() => say(A.minitaku, pick(['受け取った。貼ってくる', 'ありがとう、掲示板に貼るね'])), 1600); }
  }
  if (crossed(hm(8, 4)) && present('minitaku')) { hold(A.minitaku, null); flashPaper(); say(A.minitaku, pick(['朝刊、貼ったよ。読んでね', '今日の朝刊、掲示板にあります'])); }
  if (crossed(hm(9, 0))) say(A.claude, pick(['お仕事開始。静かに燃えてる', 'さて、今日の山を登ろう']));
  if (crossed(hm(10, 0))) say(A.chibishiba, pick(linesFor('meeting', 'chibishiba')));
  if (crossed(hm(12, 0))) { say(A.minitaku, pick(linesFor('lunch', 'minitaku'))); say(A.rascalulu, pick(['お昼寝する…しっぽ枕で', '充電タイム…zzz'])); }
  if (crossed(hm(15, 0))) say(A.chappy, pick(linesFor('snack', 'chappy')));
  if (crossed(hm(18, 0))) say(A.obsidian, pick(['今日の記録、棚にしまうね', '今日のぶん、索引つけて保管']));
  if (!demo) {
    const sp = specialOf(t);
    if (sp && crossed(sp.start)) startSpecial(sp);
    else if (sp && sp.where && cur > sp.start && cur < sp.end - 1 && cur % 3 === 0) partyChat(sp);
    if (sp && sp.where && crossed(sp.end)) { const h = A[sp.host]; if (h && present(sp.host)) say(h, pick(['おつかれさま！席に戻ろう', 'たのしかった。さあ戻ろう'])); }
    const inc = incidentOf(t);
    if (crossed(inc.at)) enqueue({ id: 'inc-' + t.ymd, type: 'incident', inc });
  }
  if (crossed(hm(22, 0)) && !demo) { const n = dailyCounts(t); addLocalChat('rascalulu', `今日の日報：投稿${n.post}本・完了${n.done}件・相談${n.consult}回・調査${n.research}回。おつかれさま！`); }
  if (crossed(hm(22, 0))) {
    const sl = demo ? 'rascalulu' : sleeperOf(t);
    if (sl !== 'claude') say(A.claude, pick(linesFor('night', 'claude')));
    say(A[sl], pick(['おやすみ…明日の朝刊が待ってる', 'ソファに沈みます…', '今夜はソファ当番です…', '充電モードに入ります…']));
  }
  if (crossed(hm(0, 0))) { bgKey = ''; }
  for (const { p, m } of todaysPosts(t)) {
    if (crossed(m) && present('minitaku')) {
      say(A.minitaku, pick(linesFor('post', 'minitaku')), 3400, false); hop(A.minitaku); hop(A.chibishiba);
      addLocalChat('minitaku', `${[p.account, p.format].filter(Boolean).join(' ')}、投稿の時間。ボタンは任せて`);
    }
  }
  // 今日の予定の10分前：担当キャラが知らせに来る（毎時の作業とオフィスのイベントは知らせない）
  if (!demo) for (const x of planItems(t)) {
    if (x.kind === 'hourly' || x.kind === 'event') continue;
    const at = x.m - REMIND_MIN; if (at < 0 || !crossed(at)) continue;
    enqueue({ id: `remind-${t.ymd}-${x.m}-${x.text}`, type: 'remind', item: x });
  }
  // ルーティンの時刻になったら、ラスカるる（るる）が作業を始める。ルーティン欄が光り、AIチャットにも出る
  const R = routinesOverride || state.routines;
  [...R.daily.map(r => ['daily', r]), ...R.weekly.filter(r => String(r.weekday).startsWith(WD[t.wd])).map(r => ['weekly', r]), ...R.monthly.filter(r => r.day === t.d).map(r => ['monthly', r])]
    .filter(([, r]) => { const m = parseHM(r.time); return m != null && crossed(m); })
    .forEach(([, r], i, all) => {
      if (i) return; // 同じ時刻に重なったら、1回だけ言う
      flashCard('routines'); flashCard('planList');
      if (!present('rascalulu')) return;
      const more = all.length > 1 ? `（ほか${all.length - 1}件）` : '';
      say(A.rascalulu, `${short16(r.text)}、${pick(['取りかかるね', 'いってきます', '始めるよ', 'まかせて'])}${more}`, 3400, false); // チャットには下の1行を出す
      addLocalChat('rascalulu', `${museKind(r.text).icon} ${r.text}、${pickBy(t.ymd + r.text, ['いま取りかかってるよ', 'はじめたよ。終わったら知らせるね', 'スタート。静かに進めてる'])}`);
    });
  if (Math.floor(t.min) !== renderRoutines.lastMin) renderRoutines(); // 1分ごとに「次」を見直す
}

// ひとりごとは7人で順番に。だれかが話している間は待ち、間をあけて次の人へ（文はキャラごとの言い回しから）
let chatterIdx = 0;
function idleChatter(now, t) {
  if (now < idleAt) return;
  if (actors.some(a => a.bubble)) { idleAt = now + 1500; return; }
  idleAt = now + 7000 + Math.random() * 3000;
  const kind = t.min >= hm(12, 0) && t.min < hm(13, 0) ? 'lunch' : rawNight(t) ? 'night' : 'idle';
  for (let k = 0; k < actors.length; k++) {
    const a = actors[(chatterIdx + k) % actors.length];
    if (!a.visible || a.path.length || a.pose === 'nap' || a.busy || a.alpha < 0.5) continue;
    chatterIdx = (chatterIdx + k + 1) % actors.length;
    say(a, pick(linesFor(kind, a.c.id)), 3400, false); // ひとりごとはチャットに出さない
    return;
  }
}

function frame(now) {
  const dtAll = Math.min(1.5, Math.max(0, (now - lastFrame) / 1000)); lastFrame = now;
  const dt = Math.min(0.1, dtAll);
  const t = jst(nowMs());
  // 画面が裏に回ってコマ数が落ちても、歩く速さは時間どおりにする
  for (let left = dtAll; left > 0; left -= 0.1) { const d = Math.min(0.1, left); actors.forEach(a => step(a, d)); }
  // 3D表示のときは、2Dの絵は描かない（人の動き・出来事・ひとりごとは同じように進める）
  if (view3d) {
    actors.forEach(a => { if (a.bubble && now > a.bubble.until) a.bubble = null; });
    effects.signs = effects.signs.filter(s => now - s.t0 < s.ms);
    effects.confetti.length = 0;
    idleChatter(now, t);
    maybeErrand(now, t); fidget(now); sleepTalk(now);
    requestAnimationFrame(frame);
    return;
  }
  const key = [canvas.width, scale, t.ymd, t.h, Math.floor(t.mi / 5), weatherKey(), state.trophies, (state.newspaper || {}).date, isNight(t), isDusk(t), lightMode].join('|');
  if (key !== bgKey) { drawBackground(t); bgKey = key; }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bg, 0, 0);
  drawWeatherFx(now);
  base(ctx);
  const list = staticDrawables(t);
  list.push(bossRugDrawable());
  DESK_CAST.forEach(c => { list.push(deskDrawable(c, t)); list.push(chairDrawable(c)); list.push(chairArmsDrawable(c)); });
  list.push({ depth: 27.05 + 4.95, draw: () => drawTaskBadge('obsidian', up(iso(27.05, 4.95), 17)) });
  actors.forEach(a => list.push(actorDrawable(a, now)));
  list.sort((p, q2) => p.depth - q2.depth).forEach(d => { base(ctx); d.draw(); });
  drawShade(t);
  base(ctx);
  plates(now);
  drawBubbles(now);
  drawSigns(now);
  drawConfetti(dt);
  idleChatter(now, t);
  maybeErrand(now, t); fidget(now); sleepTalk(now);
  requestAnimationFrame(frame);
}

/* ---------- はじまり ---------- */
// 画像を読み終えてから描き始める（最大3秒待つ）
function preload() {
  const all = Object.values(sprites).map(im => (im.decode ? im.decode() : Promise.resolve()).catch(() => {}));
  return Promise.race([Promise.all(all), wait(3000)]);
}
let shown = false;
function reveal() { if (shown || !bootDone) return; shown = true; stageEl.classList.remove('loading'); }
// 最初の読み込み：設定画面の名前とルーティンが届くまで（最大3.5秒）、仮の名前・仮のルーティンを見せない
let bootDone = false; const bootGot = { chars: false, routines: false };
function finishBoot() { if (bootDone) return; bootDone = true; document.documentElement.classList.remove('booting'); renderChat(); renderRoutines(); renderMembers(); renderFlow(); renderInsta(); requestAnimationFrame(reveal); }
function bootPart(k) { bootGot[k] = true; if (bootGot.chars && bootGot.routines) finishBoot(); }
if (!window.officeSB) setTimeout(finishBoot, 0); else setTimeout(finishBoot, 3500);
function start() {
  resize();
  const t = jst(nowMs());
  tick(t, true);
  renderHeader(t); renderPaper(); renderChat(); renderTasks(); renderRoutines();
  setInterval(() => { const tt = jst(nowMs()); renderHeader(tt); tick(tt, false); renderDaily(tt); refreshCard(); renderMembers(); renderKpis(); syncTabs(); renderCharts(); renderWork(); renderWeekCmp(); renderIgTrend(); renderStamps(); renderFlow(); }, 500);
  renderFlow();
  requestAnimationFrame(now => { frame(now); requestAnimationFrame(reveal); });
  fetchState().then(() => {
    const tt = jst(nowMs());
    toast(`${greetingOf(tt)}、代表！`);
    if (present('chibishiba')) say(A.chibishiba, `${greetingOf(tt)}！`, 4200);
    else if (present('claude')) say(A.claude, `${greetingOf(tt)}！`, 4200);
  });
  setInterval(fetchState, Math.max(15000, CFG.pollMs || 60000));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) fetchState(); });
}
if (qs.has('debug')) window.__office = { findPath, blockedAt, actors, state: () => state, enqueue, errand: id => runErrand(A[id], ERRANDS.find(e => e.who === id)), incident: id => enqueue({ id: 'inc-test-' + id, type: 'incident', inc: INCIDENTS.find(x => x.id === id) }), incidentOf: () => incidentOf(jst(nowMs())) };
// タスク欄（tasks.js）に渡すもの
window.__officeKit = { $, el, elP, CAST, nameOf, getState: () => state,
  // 設定画面の内容をオフィスに反映する
  applyCharacters(rows) {
    rows.forEach(r => { const c = BY[r.id]; if (!c) return; if (r.name) c.name = r.name; if (r.role != null) c.role = r.role; if (r.icon) ICONS[r.id] = r.icon; else delete ICONS[r.id]; });
    renderChat(); renderTasks(); renderRoutines(); renderPaper(); renderFlow(); instaKey = ''; renderInsta(); cardKey = ''; dailyKey = ''; membersKey = ''; bootPart('chars');
  },
  setRoutines(r) { routinesOverride = plainRoutines(r); renderRoutines(); bootPart('routines'); },
  bootPart, say: (id, text) => { const a = A[id]; if (a && a.visible && !a.leaving) say(a, text); },
  // 3D表示（office3d.js）に渡すもの：2Dが動かしている人の状態と、部屋の決まり
  setView3d(on) { view3d = !!on; if (!on) bgKey = ''; },
  openCard: id => openCard(id),
  pet: id => petChar(id),
  toast: text => toast(text),
  world: { GX, GY, PLANTS, COPIER, DESK_CAST, actors, byId: A, CAST, seatOf, homeOf, FLOOR, FLOOR_DAY, zoneOf, WINDOWS, MEET_C, NAP, PENDING_BOX, pendingCount, effects, reduceMotion,
    isSeated, presenceOf, isNight, isDusk, isDark, lightMode: () => lightMode, isNightEmpty, skyColors, decorOf, weatherKey, drawView, getState: () => state,
    time: () => jst(nowMs()), jstOf: jst, special: () => specialOf(jst(nowMs())), museWork: () => { const w = museWorkNow(jst(nowMs())); return w ? `${w.kind.icon} ${short12(dispName(w.text))}` : ''; } } };
/* ---------- キャラの説明カード：キャラ（2Dの絵・名札、3Dの名札、連携のしくみの図）を押すと出る ---------- */
// 「どんなキャラ？」はオフィスでの設定。チャッピー＝ChatGPT、ジェミたん＝Gemini は名前からの対応（違えばここを直す）
const CHAR_INFO = {
  rascalulu: { what: 'Museのキャラ。毎朝AIニュースを発行し、決まった時刻の定期作業をこなすAIアシスタント', does: '朝刊を玄関で受け取って届ける／連絡を仕分ける／ルーティン（定期作業）をこなす', link: ['minitaku', 'obsidian'], linkText: '朝刊を{minitaku}に手渡す。保管の作業は{obsidian}のいる保管室で' },
  minitaku: { what: 'AIやDXの推進を担うキャラ', does: 'AI・DXの推進役。新しいAIの使い方を考えて判断する／朝刊を掲示板に貼り出す', link: ['chappy', 'gemini'], linkText: '迷ったら{chappy}に相談し、数字は{gemini}に確かめてもらう' },
  chibishiba: { what: 'チームの代表のキャラ', does: '会議で方針を決める。みんなの仕事を見て回り、ほめる', link: ['minitaku', 'claude'], linkText: '{minitaku}や{claude}の様子を見に行く' },
  claude: { what: 'Anthropic のAI「Claude」のキャラ。このオフィスでは Claude Code として開発を担当', does: '依頼書を受け取り、コードを書いて画面で確かめ、レポートを書いて完了させる', link: ['obsidian'], linkText: '依頼書は{obsidian}から受け取り、完了書は{obsidian}が保管する' },
  obsidian: { what: 'ノートアプリ「Obsidian」のキャラ。資料室・保管室に常駐', does: 'MOCフォルダの依頼書・完了書・レポートを保管し、依頼書を{claude}に届ける', link: ['claude'], linkText: '依頼書を{claude}に手渡し、完了書を受け取って保管する' },
  chappy: { what: 'OpenAI のAI「ChatGPT」のキャラ', does: '相談役。別の角度からの意見や反対意見を出す。15時はおやつ係', link: ['minitaku'], linkText: '{minitaku}の相談にのる' },
  gemini: { what: 'Google のAI「Gemini」のキャラ', does: '調査役。資料を調べて比べ、裏を取る', link: ['minitaku'], linkText: '調べた資料を{minitaku}に届ける' },
};
function nowDoing(a) {
  const st = presenceOf(a), t = jst(nowMs()), k = a.key || '';
  const out = [];
  if (st.k === 'off') {
    out.push(st.label === '外出中' ? '用事でオフィスの外に出ています' : '退社しています（不在）');
    const r = lastRealBy(a.c.id);
    if (st.label !== '外出中' && r && nowMs() - r < 3 * 3600e3) out.push(`オフィスにはいませんが、リモートで対応しています（AIチャットの「📝記録」・${clockText(jst(r))}）`);
  } else {
    const w = a.c.id === 'rascalulu' ? museWorkNow(t) : null;
    // 用事・できごとで席を外しているときは、それを先に出す（姿が見えないのに「作業中」と出ないように）
    if (a.borrowed) out.push('できごとの対応中（受け渡し・相談・お祝いなど）');
    else if (a.errand) out.push('用事で席を外しています');
    else if (w) out.push(`${w.kind.icon} Museの作業中：${dispName(w.text)}${atHome(a) ? '' : '（席を離れて作業）'}`);
    else if (k.startsWith('party-')) { const sp = specialOf(sceneT(t)); out.push(sp ? `${sp.icon} ${sp.title}に参加中` : 'みんなと集まっています'); }
    else if (k === 'meet') out.push('会議室で会議中');
    else if (k === 'lunch') out.push('お昼ごはん中');
    else if (k === 'nap') out.push('休憩室で休んでいます');
    else if (k.startsWith('snack')) out.push('みんなにおやつを配っています');
    else if (k.startsWith('news')) out.push('朝刊の受け渡し中');
    else if (k === 'archive') out.push('保管室で記録を管理しています');
    else if (k === 'forgot') out.push('忘れ物を取りに来ています');
    else if (st.k === 'in') out.push(`席で仕事中（${a.c.role || '在席'}）`);
    else out.push(st.label);
  }
  const b = window.officeTasks && window.officeTasks.deskBadge ? window.officeTasks.deskBadge(a.c.id) : null;
  if (b && b.open) out.push(`担当のタスク：残り${b.open}件${b.late ? '（期限切れあり）' : ''}`);
  if (a.bubble && a.bubble.until > performance.now()) out.push(`いまのひとこと：「${a.bubble.text}」`);
  return out;
}
// 本物の記録（state.json のチャット・できごと）で、そのキャラが最後に話した時刻
function lastRealBy(id) {
  let last = 0;
  const hit = (who, at) => { const c = castOf(who), ms = Date.parse(at); if (c && c.id === id && isFinite(ms) && ms > last) last = ms; };
  (state.chat || []).forEach(m => hit(m.who, m.at));
  const used = new Set();
  (state.events || []).forEach(e => chatFromEvent(e, used).forEach(m => hit(m.who, e.at)));
  return last || null;
}
// メンバー欄：オフィスの下に7人のボタン。姿が見えないとき（退社・外出）も、キーボードでも、説明カードを開ける
let membersKey = '';
function renderMembers() {
  const box = $('members'); if (!box) return;
  const list = CAST.map(c => { const st = presenceOf(A[c.id]); return { c, st }; });
  const key = list.map(({ c, st }) => c.name + c.role + st.k + st.label + (ICONS[c.id] || '')).join('|');
  if (key === membersKey) return;
  const focusId = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.mid;
  membersKey = key; box.textContent = '';
  list.forEach(({ c, st }) => {
    const b = el('button', 'mem ' + st.k); b.type = 'button'; b.dataset.mid = c.id;
    b.appendChild(avatar(c.id));
    // 役割・担当アカウント・状態は、キャラの上ではなくここに書く（v11）
    const ac = ACCTS.find(x => x.owner === c.id);
    // 1行目：名前＋担当アカウント、2行目：状態＋役割（どのボタンも幅をそろえて2行に収める）
    const tx = el('span', 'mem-tx'); const top = el('span', 'mem-top'); top.appendChild(el('b', null, c.name));
    if (ac) top.appendChild(el('span', 'mem-acct', `📱${ac.name}`));
    tx.appendChild(top);
    const sub = el('small', null); sub.appendChild(el('span', 'mem-st', st.k === 'in' ? '在席' : st.label));
    if (c.role) sub.appendChild(el('span', 'mem-role', c.role));
    tx.appendChild(sub); b.appendChild(tx);
    b.setAttribute('aria-label', `${c.name}（${st.k === 'in' ? '在席' : st.label}・${c.role || ''}${ac ? '・' + ac.name + '担当' : ''}）の説明を見る`);
    b.onclick = () => openCard(c.id);
    box.appendChild(b);
    if (focusId === c.id) b.focus({ preventScroll: true });
  });
}
let cardId = null, cardKey = '', cardOpener = null;
function openCard(id) {
  if (!A[id]) return;
  cardId = id; cardKey = '';
  if (document.activeElement && document.activeElement !== document.body) cardOpener = document.activeElement;
  const box = $('charCard'); box.hidden = false;
  refreshCard();
  $('ccClose').focus({ preventScroll: true });
  requestAnimationFrame(() => {
    const r = box.getBoundingClientRect(), top = ($('top') || document.querySelector('.top')).getBoundingClientRect().bottom;
    if (r.top < top + 8 || r.bottom > innerHeight) box.scrollIntoView({ block: r.height > innerHeight - top ? 'start' : 'center', behavior: reduceMotion ? 'auto' : 'smooth' });
  });
}
function closeCard() { if (!cardId) return; cardId = null; $('charCard').hidden = true; if (cardOpener && cardOpener.focus) cardOpener.focus({ preventScroll: true }); cardOpener = null; }
function refreshCard() {
  if (!cardId) return;
  const a = A[cardId], c = a.c, info = CHAR_INFO[c.id] || {};
  const here = present(c.id);
  $('ccPet').hidden = !canPet(cardId); $('ccPet').disabled = !here; $('ccGift').disabled = !here;
  const v3 = window.__officeKit && window.__officeKit.view3d;
  $('ccFollow').disabled = !here;
  $('ccFollow').textContent = v3 && v3.following() === c.id ? '👀 追いかけをやめる' : '👀 追いかける';
  const lv = love[c.id] || 0;
  $('ccLove').textContent = here ? `なかよし度 ♥${lv}（${loveRank(lv)}）` : '不在のときは遊べません';
  const st = presenceOf(a), now = nowDoing(a);
  const key = [c.name, c.role, st.k, st.label, now.join('|')].join('#');
  if (key === cardKey) return;
  cardKey = key;
  const ava = $('ccAva'); ava.textContent = ''; ava.appendChild(avatar(c.id));
  $('ccName').textContent = c.name;
  $('ccRole').textContent = c.role || '';
  const s2 = $('ccState'); s2.textContent = st.label === c.role ? '在席' : st.label; s2.className = 'cc-state ' + st.k;
  $('ccWhat').textContent = dispName(info.what || '未確認');
  $('ccDoes').textContent = dispName(info.does || c.role || '未確認');
  const ul = el('ul'); now.forEach(x => ul.appendChild(el('li', null, x)));
  const nowBox = $('ccNow'); nowBox.textContent = ''; nowBox.appendChild(ul);
  const lk = $('ccLink'); lk.textContent = '';
  lk.appendChild(el('span', null, dispName(info.linkText || '')));
  (info.link || []).forEach(id => { const b = el('button', 'cc-chip', nameOf(id)); b.type = 'button'; b.onclick = () => openCard(id); lk.appendChild(b); });
}
$('ccClose').addEventListener('click', closeCard);
document.addEventListener('keydown', ev => {
  if (ev.key !== 'Escape' || $('paperModal').open) return;
  if (cardId) closeCard(); else if (demo) stopDemo();
});

/* ---------- 触って遊ぶ：なでる・差し入れ（なかよし度は、この端末にだけ保存） ---------- */
const LOVE_KEY = 'office-love';
let love = {};
try { love = JSON.parse(localStorage.getItem(LOVE_KEY) || '{}') || {}; } catch (_) { love = {}; }
const loveRank = n => (n >= 40 ? '親友' : n >= 15 ? 'だいすき' : n >= 5 ? 'なかよし' : 'はじめまして');
const PET_LINES = {
  rascalulu: ['えへへ、しっぽがゆれちゃう', 'もっとなでて〜', '朝刊より、なでなでが好き', 'ふわふわでしょ？'],
  minitaku: ['お、ありがとうございます！', '元気出ました。次のAI、試します', 'なでられると、アイデアが浮かぶ'],
  chibishiba: ['代表をなでるとは…やるな', 'ふむ。悪くない', '…もう少しだけ頼む'],
  claude: ['ありがとう。静かにうれしい', '処理速度が3%上がった気がする', 'ふふ。続きを書く元気が出た'],
  obsidian: ['きらり。記録しておくね', '結晶がちょっと光ったよ', 'なでなで、索引に追加'],
  chappy: ['うれしい！反対意見はなし', 'もう一回！別の角度からも', 'えへへ、照れるなあ'],
  gemini: ['わっ、うれしい！', '星3つのなでなで！', '調べものの元気、満タン'],
};
const TOO_MUCH = ['くすぐったいよ〜', 'ちょっと、なですぎ！', 'もう、毛並みが…'];
const GIFTS = [{ icon: '🍩', name: 'ドーナツ' }, { icon: '☕', name: 'コーヒー' }, { icon: '🍙', name: 'おにぎり' }, { icon: '🍰', name: 'ケーキ' }, { icon: '🍵', name: 'お茶' }, { icon: '🍪', name: 'クッキー' }, { icon: '🍊', name: 'みかん' }];
const GIFT_LINES = ['{g}だ！ありがとう、代表', 'わーい、{g}！いただきます', '{g}、ちょうど欲しかった', '代表からの{g}、しみる…'];
const LOVE_UP = { 5: 'なかよしになれたね！', 15: '代表、だいすき！', 40: 'もう親友だね！' };
const recentPets = {};
function addLove(id, k) {
  const before = love[id] || 0; love[id] = before + k;
  try { localStorage.setItem(LOVE_KEY, JSON.stringify(love)); } catch (_) {}
  const hit = Object.keys(LOVE_UP).map(Number).find(n => before < n && love[id] >= n);
  if (hit) setTimeout(() => { if (present(id)) { say(A[id], LOVE_UP[hit], 3600, false); hop(A[id]); popSign([A[id].x, A[id].y], `♥ ${loveRank(love[id])}`, '#e85d8a', 3600); } }, 1500);
  cardKey = ''; refreshCard();
}
// 3D で頭の上に浮かぶハート（2D は札の ♥ だけ）
function floatHearts(id, icon, n) {
  const now = performance.now();
  effects.hearts = effects.hearts.filter(h => now - h.t0 < 2500);
  for (let i = 0; i < n; i++) effects.hearts.push({ id, icon, t0: now + i * 180, dx: (Math.random() - 0.5) * 0.5, dz: (Math.random() - 0.5) * 0.3, ph: Math.random() * 6 });
}
function petChar(id) {
  const a = A[id]; if (!a || !present(id) || !canPet(id)) return;
  const now = performance.now();
  const list = (recentPets[id] || []).filter(x => now - x < 8000); list.push(now); recentPets[id] = list;
  hop(a);
  say(a, list.length > 5 ? pick(TOO_MUCH) : pick(PET_LINES[id] || ['ありがとう！']), 2600, false);
  popSign([a.x, a.y], '♥', '#e85d8a', 1600);
  floatHearts(id, '♥', 3);
  addLove(id, 1);
}
function giftChar(id) {
  const a = A[id]; if (!a || !present(id)) return;
  const g = pick(GIFTS);
  hop(a); say(a, pick(GIFT_LINES).replace('{g}', g.name), 3200, false);
  popSign([a.x, a.y], `${g.icon} ${g.name}`, '#e8873a', 2800);
  floatHearts(id, g.icon, 1); floatHearts(id, '♥', 2);
  addLove(id, 2);
  addLocalChat(id, `代表から${g.name}の差し入れ！ありがとう ${g.icon}`);
}
$('ccPet').addEventListener('click', () => cardId && petChar(cardId));
$('ccGift').addEventListener('click', () => cardId && giftChar(cardId));
$('ccFollow').addEventListener('click', () => {
  const v = window.__officeKit && window.__officeKit.view3d; if (!v || !cardId) return;
  if (v.following() === cardId) v.unfollow(); else { v.follow(cardId); closeCard(); }
  cardKey = ''; refreshCard();
});

/* ---------- 連携のしくみ（図）：依頼・朝刊・相談と調査の流れ。できごとが起きると、その流れが光る ---------- */
// キャラの下には設定画面の「役割」をそのまま出す（図と設定で書き方が食い違わないように）。各キャラは図に1回だけ出す
// 連携のしくみ（2026-12-15 作り直し。たくみ「どのAIがどこに何を書いて保管すると、どこに反映されるか。直感的にわかるように」）
//  1行＝1本のつながり。書く人 → 何を → 書く場所（保管） → オフィスのどこに出るか → いつ → 最後に届いた時刻と灯
//  灯：緑＝動いている、橙＝いつもの間隔より長く届いていない（止まっているかも）、灰＝まだ一度も届いていない
const FLOW = [
  { who: 'rascalulu', items: [
    { k: 'news', link: 'newspaper', types: ['newspaper'], what: 'AIニュースの朝刊', file: 'オフィス/朝刊.md', keep: '全文は 朝刊アーカイブ に日付ごとに保管', shows: '上の朝刊の帯・掲示板', when: '毎朝 8:00', staleH: 26 },
    { k: 'insta', link: 'insta', types: ['grow', 'milestone'], what: 'インスタ3アカウントのフォロワー数・投稿数・直近の投稿日', file: 'オフィス/インスタ.md', shows: '指標 › 発信ボード', when: '数を見た日', staleH: 48 },
    { k: 'stamps', link: 'stamps', types: ['stamp_new', 'stamp_ok', 'stamp_sales'], what: 'LINEスタンプのセットの数（下書き・審査中・販売中）', file: 'オフィス/LINEスタンプ.md', shows: '指標 › 発信ボード › LINEスタンプ', when: '数が変わったとき', staleH: 24 * 7 },
    { k: 'usage', link: 'usage', types: [], what: 'Muse の週の使用率とリセット日時', file: 'オフィス/使用量.md', shows: '指標 › 使用量・上の帯', when: '毎時', staleH: 3 },
    { k: 'plans', link: 'plans', types: [], what: '代表の予定', file: 'オフィス/予定.md', shows: '左の予定・10分前に知らせに来る', when: '予定が入ったとき' },
    { k: 'posts', link: 'posts', types: ['post'], what: '投稿の予定', file: 'オフィス/投稿予定.md', shows: '予定・カレンダー', when: '決まったとき', staleH: 24 * 7 },
    { k: 'events', link: 'events', types: ['consult', 'research', 'post', 'boost', 'dm'], what: '投稿・相談・調査などのできごと', file: 'オフィス/できごと.md', shows: 'オフィスの動き・稼働・日報', when: 'あったとき', staleH: 24 },
    { k: 'chat', link: 'chat', types: [], what: 'ひとこと', file: 'オフィス/会話.md', shows: 'AIチャット', when: '話したいとき', staleH: 48 },
    { k: 'patrol', link: 'patrol', types: [], what: '巡回で拾ったネタ（要旨・転用案・元の投稿）', file: 'オフィス/巡回ネタ.md', shows: '巡回ネタ（手元で開いたときだけ）', when: '毎日13:00の巡回のあと', staleH: 48 },
  ] },
  { who: 'claude', items: [
    { k: 'moc', link: 'moc', types: ['moc', 'start'], what: '依頼書を受け取って作業する', file: '依頼書/', shows: '承認待ちの棚・タスク・稼働 › 仕事の流れ', when: '「依頼書確認して」と言われたとき' },
    { k: 'done', link: 'done', types: ['done'], what: '終えた依頼書とレポート', file: '完了書/・レポート/', shows: '完了の動き・トロフィー・仕事の流れ', when: '作業が終わったとき' },
    { k: 'cusage', link: 'claude_usage', types: [], what: 'Claude の使用率とリセット日時', file: 'Mac の中（自動）', shows: '指標 › 使用量', when: '使うたび', staleH: 12 },
  ] },
  { who: 'mac', items: [
    { k: 'sync', link: 'sync', types: [], what: '上のファイルを全部読み、個人情報を外して1つにまとめる', file: 'state.json（GitHub）', shows: 'オフィスが60秒ごとに読む', when: '5分ごと', staleH: 0.5 },
  ] },
  { who: 'settings', items: [
    { k: 'rt', link: null, types: [], what: 'ルーティン・キャラの名前・タスク', file: '設定画面のデータベース', shows: 'ルーティン・予定・カレンダー・タスク', when: '変えたとき' },
  ] },
];
const FLOW_WHO = { mac: { icon: '🖥️', name: 'Mac', sub: 'オフィス更新' }, settings: { icon: '⚙️', name: '設定画面', sub: '代表・ログインした人' } };
const agoText = ms => { const m = Math.round(ms / 60e3); return m < 1 ? 'たった今' : m < 60 ? `${m}分前` : m < 60 * 48 ? `${Math.round(m / 60)}時間前` : `${Math.round(m / 1440)}日前`; };
function linkState(it, now) {
  if (!it.link) return { cls: 'na', label: '—', title: '設定画面で直したとき、すぐ反映' };
  const at = state.links && Date.parse(state.links[it.link]); now = Date.now(); // 灯は本当の時刻で（?time= の場面の時刻ではなく）
  if (!at || isNaN(at)) return { cls: 'na', label: 'まだない', title: 'まだ一度も届いていません' };
  const age = now - at, j = jst(at), when = `${j.mo}/${j.d} ${pad2(j.h)}:${pad2(j.mi)}`;
  if (it.staleH && age > it.staleH * 3600e3) return { cls: 'warn', label: agoText(age), title: `最後に届いたのは ${when}。いつもの間隔より長く届いていません` };
  return { cls: 'ok', label: agoText(age), title: `最後に届いたのは ${when}` };
}
let flowNames = '', flowKey = '';
function renderFlow() {
  const box = $('flow'); if (!box) return;
  const now = Date.now();
  const key = JSON.stringify([Math.floor(now / 60e3), state.links, CAST.map(c => c.name)]);
  if (key === flowKey) return; flowKey = key;
  flowNames = CAST.map(c => c.name + c.role).join('|');
  box.textContent = '';
  // 全体の道すじ：書く → Obsidian に保管 → Mac が読む → オフィスに出る
  const path = el('ol', 'lk-path');
  [['✍️', 'AI が書く', `${nameOf('rascalulu')}・${nameOf('claude')}`], ['🗂️', 'Obsidian に保管', 'MOC フォルダ'], ['🖥️', 'Mac が読む', '5分ごと'], ['🏢', 'オフィスに出る', '60秒ごとに更新']]
    .forEach(([ic, b, sm]) => { const li = el('li', 'lk-step'); li.appendChild(el('span', 'flow-ic', ic)); li.appendChild(el('b', null, b)); li.appendChild(el('small', null, sm)); path.appendChild(li); });
  box.appendChild(path);
  // つながりの点検のまとめ
  const all = FLOW.flatMap(g => g.items).filter(it => it.link), sts = all.map(it => [it, linkState(it, now)]);
  const ok = sts.filter(([, x]) => x.cls === 'ok').length, warn = sts.filter(([, x]) => x.cls === 'warn');
  const sum = el('p', 'lk-sum' + (warn.length ? ' warn' : ''));
  sum.appendChild(el('b', null, `つながり ${all.length}本のうち ${ok}本が動いています`));
  if (warn.length) sum.appendChild(el('span', null, `止まっているかも：${warn.map(([it]) => it.file.replace(/^オフィス\//, '')).join('・')}`));
  box.appendChild(sum);
  // 表
  const tb = el('table', 'lk-table'), hd = el('tr');
  ['何を', '書く場所', 'オフィスに出る所', 'いつ', '最後に届いた'].forEach(h => hd.appendChild(el('th', null, h)));
  const th = el('thead'); th.appendChild(hd); tb.appendChild(th);
  FLOW.forEach(g => {
    const body = el('tbody', 'lk-group'), gr = el('tr', 'lk-who'), gc = el('th'); gc.colSpan = 5; gc.setAttribute('scope', 'rowgroup');
    if (FLOW_WHO[g.who]) { gc.appendChild(el('span', 'flow-ic', FLOW_WHO[g.who].icon)); gc.appendChild(el('b', null, FLOW_WHO[g.who].name)); gc.appendChild(el('small', null, FLOW_WHO[g.who].sub)); }
    else { const b = el('button', 'lk-av'); b.type = 'button'; b.appendChild(avatar(g.who)); b.onclick = () => openCard(g.who); b.setAttribute('aria-label', `${nameOf(g.who)}の説明を見る`); gc.appendChild(b); gc.appendChild(el('b', null, nameOf(g.who))); gc.appendChild(el('small', null, g.who === 'rascalulu' ? 'Muse' : 'Claude Code')); }
    gr.appendChild(gc); body.appendChild(gr);
    g.items.forEach(it => {
      const st = linkState(it, now), r = el('tr', 'flow-lane lk-row'); r.dataset.k = it.k;
      const w = el('td', 'lk-what'); w.appendChild(phraseFrag(it.what)); r.appendChild(w);
      const f = el('td', 'lk-file', it.file); if (it.keep) f.title = it.keep; r.appendChild(f);
      r.appendChild(el('td', 'lk-shows', it.shows));
      r.appendChild(el('td', 'lk-when', it.when));
      const s2 = el('td', 'lk-st ' + st.cls); s2.appendChild(el('i', 'lk-led')); s2.appendChild(el('span', null, st.label)); s2.title = st.title; r.appendChild(s2);
      body.appendChild(r);
    });
    tb.appendChild(body);
  });
  box.appendChild(tb);
  // 案内ページ（3アカウントへの行き先ボタン）への入口：1行だけ。行き先は代表が決めるまで出さない（仮のURLを公開ページに出さない）
  const url = (CFG.guideUrl || '').trim();
  const g = el('p', 'flow-guide'); g.appendChild(el('span', 'flow-ic', '📱'));
  if (/^https:\/\//.test(url)) { const a = el('a', null, '発信の案内ページ'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; g.appendChild(a); }
  else { const sp = el('span', null, '発信の案内ページ'); sp.appendChild(el('span', 'nw', '：準備中')); g.appendChild(sp); }
  box.appendChild(g);
}
function flowPulse(type) {
  const lane = FLOW.flatMap(g => g.items).find(l => l.types.includes(type)); if (!lane) return;
  const sec = document.querySelector(`.flow-lane[data-k="${lane.k}"]`); if (!sec) return;
  sec.classList.remove('live'); void sec.offsetWidth; sec.classList.add('live');
  clearTimeout(sec._t); sec._t = setTimeout(() => sec.classList.remove('live'), 9000);
}

/* ---------- 今日の日報：夜（夜の表示のとき）に、今日の活動を数えて出す ---------- */
function dailyCounts(t) {
  const n = { post: 0, done: 0, consult: 0, research: 0, moc: 0, work: 0 };
  if (demo) return Object.assign(n, demo.counts, { demo: true });
  (state.events || []).forEach(e => { if (e.at && jst(Date.parse(e.at)).ymd === t.ymd && n[e.type] != null) n[e.type]++; });
  const R = routinesOverride || state.routines || {};
  const todays = [...(R.daily || []).filter(r => r.every !== 'hour'), ...(R.weekly || []).filter(r => String(r.weekday || '').startsWith(WD[t.wd])), ...(R.monthly || []).filter(r => r.day === t.d)].filter(r => parseHM(r.time) != null);
  n.rtAll = todays.length; n.rtPast = todays.filter(r => parseHM(r.time) <= t.min).length;
  n.tasks = window.officeTasks && window.officeTasks.doneOn ? window.officeTasks.doneOn(t.ymd) : null;
  return n;
}
let dailyKey = '';
function renderDaily(t) {
  const card = $('dailyCard'); if (!card) return;
  // 手動の朝モードで、本当は夜の時刻のときは、日報を隠している理由だけ出す
  const why = !isDark(t) && lightMode === 'day' && isDarkAuto(t);
  const show = isDark(t) || why;
  if (card.hidden === show) card.hidden = !show;
  card.classList.toggle('why', why);
  if (!show) return;
  if (why) {
    if (dailyKey === 'why') return; dailyKey = 'why';
    $('dailyDate').textContent = `${t.mo}/${t.d}（${WD[t.wd]}）`; $('dailyGrid').textContent = '';
    $('dailyNote').textContent = '夜の表示のときに出ます';
    return;
  }
  const n = dailyCounts(t);
  const key = JSON.stringify([t.ymd, n, nameOf('rascalulu'), t.min >= incidentOf(t).at, (specialOf(t) || {}).id && t.min >= specialOf(t).start]);
  if (key === dailyKey) return;
  dailyKey = key;
  $('dailyDate').textContent = `${t.mo}/${t.d}（${WD[t.wd]}）${n.demo ? '・デモ' : ''}`;
  const grid = $('dailyGrid'); grid.textContent = '';
  const item = (icon, label, val, unit) => { const li = el('li', 'daily-item'); li.appendChild(el('span', 'daily-ic', icon)); li.appendChild(el('span', 'daily-label', label)); const v = el('span', 'daily-val'); v.appendChild(el('b', null, String(val))); v.appendChild(document.createTextNode(unit)); li.appendChild(v); grid.appendChild(li); };
  item('📱', '投稿', n.post, '本');
  item('✅', '完了', n.done, '件');
  item('💬', '相談', n.consult, '回');
  item('🔍', '調査', n.research, '回');
  item('📝', '届いた依頼書', n.moc, '件');
  if (!n.demo && n.tasks != null) item('☑️', '終えたタスク', n.tasks, '件');
  if (!n.demo) item('🕘', '過ぎた定期作業', `${n.rtPast}/${n.rtAll}`, '件');
  if (!n.demo) {
    const sp = specialOf(t), inc = incidentOf(t);
    if (sp && t.min >= sp.start) { const li = el('li', 'daily-item wide'); li.appendChild(el('span', 'daily-ic', sp.icon)); li.appendChild(el('span', 'daily-label', '今日のイベント')); li.appendChild(el('span', 'daily-text', `${sp.title}（${fmtHM(sp.start)}）`)); grid.appendChild(li); }
    if (t.min >= inc.at) { const li = el('li', 'daily-item wide'); li.appendChild(el('span', 'daily-ic', inc.icon)); li.appendChild(el('span', 'daily-label', '今日の小さな事件')); li.appendChild(el('span', 'daily-text', `${dispName(inc.title)}（${fmtHM(inc.at)}）`)); grid.appendChild(li); }
  }
  // 説明文は出さない（2026-12-15 たくみ「日報欄の説明はいらない」）。数の出どころは見出しにマウスを乗せたときだけ
  $('dailyNote').textContent = '';
  $('dailyDate').title = n.demo ? 'デモで起きたできごとの数（本物の記録ではありません）'
    : '投稿〜届いた依頼書は、できごと.md・依頼書・完了書から。終えたタスクは左のタスク欄から。どれも今日の分';
}

/* ---------- 季節・曜日のイベント：その時間はみんなで集まる ---------- */
// 休憩室で集まるとき：ソファに4人が座り、ほかの3人はローテーブルのまわりでグラスを持つ（ソファは4人がけ）
const PARTY_SOFA = { gemini: SOFA_SPOTS[0], chappy: SOFA_SPOTS[1], rascalulu: SOFA_SPOTS[2], claude: SOFA_SPOTS[3] };
const PARTY_BREAK = { ...PARTY_SOFA, minitaku: [4.9, 21.0], chibishiba: [3.4, 22.2], obsidian: [3.4, 19.9] };
function partySpot(c, sp) {
  if (sp.where === 'meet') return meetSpot(c);
  if (sp.where === 'break') return PARTY_BREAK[c.id] || BREAK[0];
  return c.id === 'obsidian' ? [ARCHIVE_SPOT[0] - 0.9, ARCHIVE_SPOT[1] + 0.4] : exitOf(c); // side：自分の机の横
}
function specialOf(t) {
  const { mo, d, wd } = t;
  const lastDay = new Date(Date.UTC(t.y || 2000, mo, 0)).getUTCDate();
  if (mo === 12 && (d === 24 || d === 25)) return { id: 'xmas', icon: '🎄', title: 'クリスマス会', start: hm(17, 30), end: hm(17, 50), where: 'meet', host: 'chibishiba', cake: true,
    open: 'メリークリスマス！ケーキを用意したぞ', lines: ['メリークリスマス！', 'ケーキ、いちばん大きいのください', '今年もたくさん動いたね', 'サンタさん、AIにも来るかな', 'プレゼントは新しいモデルがいい'] };
  if (mo === 12 && d === 28) return { id: 'osouji', icon: '🧹', title: '大掃除', start: hm(16, 0), end: hm(16, 20), where: 'side', host: 'chibishiba',
    open: '大掃除の時間だ！机のまわりをピカピカに', lines: ['ピカピカにしよう', '古いメモ、{obsidian}に預けよう', '机の下から付箋が出てきた', 'キーボードのすき間、きれいになった'] };
  if (mo === 1 && ((d === 4 && wd >= 1 && wd <= 5) || (d >= 5 && d <= 6 && wd === 1))) return { id: 'shigoto', icon: '🎍', title: '仕事始め', start: hm(9, 0), end: hm(9, 10), where: 'meet', host: 'chibishiba',
    open: 'あけましておめでとう！今年もよろしく頼む', lines: ['あけましておめでとう！', '今年もよろしく！', '今年の目標、もう決めた？', 'おもち食べすぎた…'] };
  if (mo === 10 && d === 31) return { id: 'halloween', icon: '🎃', title: 'ハロウィン', start: hm(17, 0), end: hm(17, 15), where: 'meet', host: 'chappy',
    open: 'トリック・オア・トリート！おかし配るよ', lines: ['トリック・オア・トリート！', 'おかしくれないと、いたずらするよ', 'かぼちゃのお菓子、おいしい'] };
  if (mo === 7 && d === 7) return { id: 'tanabata', icon: '🎋', title: '七夕', start: hm(17, 0), end: hm(17, 15), where: 'meet', host: 'rascalulu',
    open: '短冊に願いごとを書こう！', lines: ['願いごと、書けた？', 'フォロワーが増えますように', 'バグが出ませんように', 'みんなが元気でいられますように'] };
  if (wd === 5) return { id: 'kanpai', icon: '🍻', title: '週末の乾杯', start: hm(18, 0), end: hm(18, 15), where: 'break', host: 'chibishiba',
    open: '今週もおつかれさま！かんぱーい', lines: ['かんぱーい！', '今週もよくがんばった', '週末なにする？', 'ジュースおかわり！', '来週もよろしく'] };
  if (wd === 1) return { id: 'chorei', icon: '📣', title: '週はじめの朝礼', start: hm(9, 0), end: hm(9, 5), where: 'meet', host: 'chibishiba',
    open: '今週もよろしく！まずは小さく、確実にいこう', lines: ['今週もよろしく！', '今週の目標、決めました', 'がんばるぞ'] };
  if (d === lastDay) return { id: 'getsumatsu', icon: '🗂️', title: '月末のしめ', start: hm(17, 0), end: hm(17, 1), where: null, host: 'obsidian',
    open: '今月の記録、しめておくね。おつかれさま', lines: [] };
  return null;
}
function startSpecial(sp) {
  toast(`${sp.icon} ${sp.title}がはじまります`);
  const host = A[sp.host];
  if (host && present(sp.host)) { say(host, sp.open, 4200, false); addLocalChat(sp.host, `${sp.icon} ${sp.open}`); }
  if (!sp.where) return;
  if (sp.cake) effects.cakeUntil = performance.now() + (sp.end - sp.start) * 60000 / SPEED;
  setTimeout(() => { burst(70); partyChat(sp); }, 7000);
}
function partyChat(sp) {
  const who = actors.filter(a => present(a.c.id) && a.key === 'party-' + sp.id && !a.path.length);
  who.sort(() => Math.random() - 0.5).slice(0, 3).forEach((a, i) => setTimeout(() => { say(a, pick(sp.lines), 3000); hop(a); }, i * 1700));
}

/* ---------- 日替わりの小さな事件：日付で決まる（同じ日なら、だれが見ても同じ事件・同じ時刻） ---------- */
function hashStr(s) { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
const INCIDENTS = [
  { id: 'coffee', icon: '☕', title: 'コーヒーこぼし事件', need: ['claude'], run: async () => borrow(['claude', 'obsidian'], async () => {
    say(A.claude, 'あっ…コーヒーこぼした'); hop(A.claude); popSign(seatOf(A.claude.c), '☕ こぼれた！', '#a0522d'); await wait(2200);
    if (present('obsidian')) { hold(A.obsidian, 'doc'); say(A.obsidian, 'ふくもの、持っていくね'); await walkTo(A.obsidian, exitOf(A.claude.c)); hold(A.obsidian, null); say(A.obsidian, 'はい、タオル。記録には残さないでおく'); await wait(2400); }
    say(A.claude, pick(['助かった…キーボードは無事', '冷却水だと思うことにする'])); await wait(2000);
  }) },
  { id: 'rainbow', icon: '🌈', title: '窓の外に虹', need: ['gemini'], run: async () => borrow(['gemini'], async () => {
    say(A.gemini, 'ねえ、外見て！'); await walkTo(A.gemini, meetSpot(A.gemini.c)); say(A.gemini, '虹が出てる！', 3000); hop(A.gemini); await wait(1600);
    actors.filter(a => a !== A.gemini && present(a.c.id) && !a.busy).slice(0, 3).forEach((a, i) => setTimeout(() => { say(a, pick(['ほんとだ！', 'きれい…', 'いいことありそう'])); hop(a); }, i * 1200));
    await wait(4200);
  }) },
  { id: 'lostdoc', icon: '📄', title: '持ち主不明の書類', need: ['obsidian'], run: async () => borrow(['obsidian'], async () => {
    hold(A.obsidian, 'doc'); say(A.obsidian, 'この書類、だれの？');
    if (present('claude')) { await walkTo(A.obsidian, exitOf(A.claude.c)); say(A.obsidian, 'これ、きみの？'); await wait(1600); say(A.claude, 'ちがうよ。でも面白そう'); await wait(1800); }
    if (present('minitaku')) { await walkTo(A.obsidian, exitOf(A.minitaku.c)); say(A.obsidian, 'じゃあ、きみの？'); await wait(1600); say(A.minitaku, 'あっ、それ僕の！探してた'); hop(A.minitaku); await wait(1800); }
    hold(A.obsidian, null); say(A.obsidian, '持ち主、見つかった。索引に書いとく'); await wait(1600);
  }) },
  { id: 'package', icon: '📦', title: '代表あての小包', need: ['rascalulu', 'chibishiba'], run: async () => borrow(['rascalulu'], async () => {
    say(A.rascalulu, 'ピンポン鳴った！見てくる'); await walkTo(A.rascalulu, DOOR_IN); await walkTo(A.rascalulu, DOOR_OUT); await wait(2500);
    hold(A.rascalulu, 'letter'); await walkTo(A.rascalulu, DOOR_IN); await walkTo(A.rascalulu, exitOf(A.chibishiba.c)); hold(A.rascalulu, null);
    say(A.rascalulu, '代表あてに小包だよ！'); await wait(1800); say(A.chibishiba, pick(['おっ、新しいマグカップだ', '頼んでた本だ。ありがとう'])); hop(A.chibishiba); await wait(2000);
  }) },
  { id: 'wifi', icon: '📶', title: 'ネットが遅い', need: ['claude', 'gemini'], run: async () => borrow(['gemini'], async () => {
    say(A.claude, 'あれ、ネットが遅い…'); await wait(1800); say(A.gemini, 'ルーター見てくる！'); await walkTo(A.gemini, WATER_SPOT); await wait(1800);
    say(A.gemini, '再起動したよ'); popSign(WATER_SPOT, '📶 復活', '#2fb36b'); await wait(1400); say(A.claude, '直った！ありがとう'); hop(A.claude); await wait(1800);
  }) },
  { id: 'sashiire', icon: '🍡', title: '{chibishiba}の差し入れ', need: ['chibishiba'], run: async () => borrow(['chibishiba'], async () => {
    hold(A.chibishiba, 'cake'); say(A.chibishiba, '差し入れを持ってきたぞ');
    for (const id of ['minitaku', 'claude', 'gemini']) { if (!present(id)) continue; await walkTo(A.chibishiba, exitOf(A[id].c)); say(A.chibishiba, 'ひとつどうだ'); await wait(1200); say(A[id], pick(['いただきます！', 'わーい、ありがとうございます', '甘いもの、助かる'])); hop(A[id]); await wait(1500); }
    hold(A.chibishiba, null);
  }) },
  { id: 'discovery', icon: '💡', title: '{gemini}の大発見', need: ['gemini', 'claude'], run: async () => borrow(['gemini'], async () => {
    say(A.gemini, 'すごい資料見つけた！'); hop(A.gemini); await wait(1400); hold(A.gemini, 'doc'); await walkTo(A.gemini, exitOf(A.claude.c)); hold(A.gemini, null);
    say(A.gemini, 'これ、読んでみて！'); await wait(1600); say(A.claude, 'おお…これは使える。あとで要約する'); hop(A.claude); await wait(2000);
  }) },
  { id: 'dajare', icon: '😆', title: '{chappy}のダジャレ', need: ['chappy'], run: async () => {
    say(A.chappy, pick(['AIが、あいさつ。なんてね', 'データが、でーたー！', '会議が快適、なんちゃって']), 3400); hop(A.chappy); await wait(2600);
    const rs = [['minitaku', '…'], ['gemini', 'ふふっ'], ['chibishiba', '座布団1枚'], ['claude', '…いまの、記録しとく？']];
    for (const [id, line] of rs) { if (!present(id)) continue; say(A[id], line, 2400); await wait(1200); }
    await wait(1200);
  } },
];
// 事件の時刻：10:30〜11:50／13:20〜14:50／15:20〜16:50 のどこか（会議・昼休み・おやつとは重ならない）
function incidentOf(t) {
  const h = hashStr('inc-' + t.ymd);
  const inc = INCIDENTS[h % INCIDENTS.length];
  const R = [[hm(10, 30), 80], [hm(13, 20), 90], [hm(15, 20), 90]];
  let off = (h >>> 8) % 260, at = 0;
  for (const [s, len] of R) { if (off < len) { at = s + off; break; } off -= len; }
  const sp = specialOf(t);
  if (sp && sp.where && at >= sp.start - 5 && at < sp.end + 5) at = hm(11, 0);
  return { ...inc, at };
}

/* ---------- 1日デモ（早回し）：ボタン1つで、1日の流れを数分で見せる ----------
   場面ごとに時計をその時刻へ進め、出来事（朝刊・依頼書・相談など）を順に再生する。終わると本当の時刻に戻る */
const DEMO = [
  { at: '06:50', hold: 5, title: '6:50 出社前', text: 'まだだれも出社していません。保管室の{obsidian}だけが常駐しています' },
  { at: '07:58', hold: 10, title: '7:00〜8:00 出社', text: 'みんなが玄関から出社して、それぞれの席に着きます' },
  { at: '08:06', ev: { type: 'newspaper' }, title: '8:00 朝刊', text: '{rascalulu}が玄関で朝刊を受け取り、{minitaku}に手渡し。{minitaku}が掲示板に貼ります' },
  { at: '09:15', ev: { type: 'moc', label: '（デモ）新しい画面' }, title: '依頼書が届く', text: '{rascalulu}が依頼書を{obsidian}に手渡し、承認待ちの棚へ。{claude}はまだ受け取りません（代表の承認待ち）' },
  { at: '09:40', ev: { type: 'start', label: '（デモ）新しい画面' }, title: '承認して着手', text: '代表が「依頼書確認して」と承認。{claude}が保管室へ受け取りに行きます' },
  { at: '10:05', hold: 10, title: '10:00 会議', text: 'みんなが会議室に集まって、今日の作戦を決めます' },
  { at: '11:00', ev: { type: 'consult', label: '（デモ）投稿の案' }, title: '相談', text: '{minitaku}が{chappy}の机へ行って、案を相談します' },
  { at: '12:20', hold: 9, title: '12:00 昼休み', text: 'お昼ごはんの時間。{rascalulu}は休憩室でお昼寝' },
  { at: '14:00', ev: { type: 'research', label: '（デモ）競合の比較' }, title: '調査', text: '{gemini}が資料室で調べて、資料を{minitaku}に届けます' },
  { at: '16:30', ev: { type: 'done', label: '（デモ）新しい画面' }, title: '依頼の完了', text: '関係者が{claude}の机に集まってお祝い。{claude}が完了書を保管室へ届け、{obsidian}が棚にしまいます' },
  { at: '19:00', ev: { type: 'post', label: '（デモ）カルーセル' }, title: '投稿', text: '{minitaku}が投稿ボタンを押し、{chibishiba}がほめます。外は夕方から夜へ' },
  { at: '23:00', hold: 10, title: '夜', text: 'みんな退社。{claude}は夜勤、{rascalulu}は休憩室で眠ります。窓の外は夜景' },
];
let demo = null;
// デモの長さの目安（v10 で場面を1つ足し、速さ1.0で約90秒を測った。速さに合わせて短くなる）
const demoLen = () => { const sec = Math.round(90 / paceSel / 10) * 10; return sec >= 60 ? `約${Math.floor(sec / 60)}分${sec % 60 ? sec % 60 + '秒' : ''}` : `約${sec}秒`; };
function demoTitle() { const b = $('demoBtn'); if (b) b.title = `1日の流れ（出社→朝刊→会議→相談→昼休み→調査→完了→投稿→退社）を${demoLen()}で見せます（速さ${paceSel.toFixed(1)}のとき）。Escで止められます`; }
function demoJump(hhmm) {
  const real = jst(realNowMs());
  const [h, m] = hhmm.split(':').map(Number);
  demoClock = Date.UTC(real.y, real.mo - 1, real.d, h, m) - JST; demoSince = Date.now();
  lastTickMin = h * 60 + m; // 飛ばした時刻のあいだの出来事は起こさない（場面ごとに再生する）
  bgKey = '';
  const t = jst(nowMs()); renderHeader(t); renderRoutines();
}
async function waitUntil(cond, maxMs) { const end = Date.now() + maxMs; while (Date.now() < end && !cond()) await wait(200); }
// スマホ（説明がオフィスの上に入る並び）では、いちばん長い場面に合わせて説明の高さを先に決める。場面ごとに下のオフィスが上下しないように
function fixDemoCapHeight() {
  const cap = $('demoCap'); cap.style.minHeight = '';
  if (getComputedStyle(cap).position !== 'static') return;
  const keep = [$('demoTitle').textContent, $('demoText').textContent];
  let max = 0;
  DEMO.forEach(st => { $('demoTitle').textContent = st.title; $('demoText').textContent = dispName(st.text); max = Math.max(max, cap.offsetHeight); });
  [$('demoTitle').textContent, $('demoText').textContent] = keep;
  cap.style.minHeight = max + 'px';
}
function showDemoCap(i, step) {
  if (i === 0) fixDemoCapHeight();
  $('demoStep').textContent = `1日デモ ${i + 1}/${DEMO.length}（全部で${demoLen()}）`;
  $('demoTitle').textContent = step.title;
  $('demoText').textContent = dispName(step.text);
  $('demoBar').style.width = `${Math.round((i + 1) / DEMO.length * 100)}%`;
  // スマホでは説明がオフィスの上に入るので、その高さだけ上のボタンを下げる
  requestAnimationFrame(() => { const cap = $('demoCap'); const h = getComputedStyle(cap).position === 'static' ? cap.offsetHeight + 8 : 0; cap.parentNode.style.setProperty('--cap-h', h + 'px'); });
}
async function runDemo() {
  if (demo) { stopDemo(); return; }
  const tok = {};
  demo = { tok, prevMode: lightMode, counts: { post: 0, done: 0, consult: 0, research: 0, moc: 0 } };
  lightMode = 'auto'; // デモのあいだは時刻どおりの朝・夜にする（保存はしない）
  $('demoCap').hidden = false; $('demoBtn').textContent = '■ 止める'; $('demoBtn').setAttribute('aria-pressed', 'true');
  document.documentElement.classList.add('demo-on');
  await waitUntil(() => !playing && !queue.length, 30000); // 本物の出来事が再生中なら、終わってから
  for (let i = 0; i < DEMO.length; i++) {
    if (!demo || demo.tok !== tok) return;
    const step = DEMO[i];
    showDemoCap(i, step);
    demoJump(step.at);
    if (step.ev) {
      await waitUntil(() => actors.every(a => a.busy || !a.path.length), 7000); // みんなが動き終わってから
      if (!demo || demo.tok !== tok) return;
      const e = Object.assign({ id: `demo-${i}`, at: new Date(nowMs()).toISOString() }, step.ev);
      if (demo.counts[e.type] != null) demo.counts[e.type]++;
      enqueue(e);
      await wait(500);
      await waitUntil(() => !playing && !queue.length, 45000);
      if (!demo || demo.tok !== tok) return;
      // まとめの一言は、出来事が終わってから（朝刊を受け取る→貼る→「貼ったよ」の順になるように）
      const at = new Date(nowMs()).toISOString();
      chatFromEvent(e).forEach(m => localChat.push({ at, who: m.who, to: m.to, text: m.text, demo: true }));
      renderChat();
      await wait(1800);
    } else await wait(step.hold * 1000);
  }
  if (demo && demo.tok === tok) stopDemo(true);
}
function stopDemo(done) {
  if (!demo) return;
  lightMode = demo.prevMode; demo = null;
  demoClock = null; manualClock = null; lastTickMin = Math.floor(sceneT(jst(nowMs())).min); bgKey = '';
  evGen++; queue.length = 0; errandRunning = 0;
  actors.forEach(a => { if (a.busy) a.muteUntil = performance.now() + 60000; a.busy = false; a.borrowed = false; a.errand = false; a.gen = null; a.bubble = null; a.carry = null; a.leaving = false; a.arriving = false; arrive(a); });
  effects.signs.length = 0;
  tick(jst(nowMs()), true); // 今の時刻の居場所へ、その場で戻す
  for (let i = localChat.length - 1; i >= 0; i--) if (localChat[i].demo) localChat.splice(i, 1);
  $('demoCap').hidden = true; $('demoCap').parentNode.style.setProperty('--cap-h', '0px'); $('demoBtn').textContent = '▶ 1日デモ'; $('demoBtn').setAttribute('aria-pressed', 'false');
  document.documentElement.classList.remove('demo-on');
  const t = jst(nowMs()); renderHeader(t); renderRoutines(); renderChat(); dailyKey = ''; renderDaily(t);
  toast(done ? '1日デモおわり。いまの時刻に戻ります' : 'デモを止めました。いまの時刻に戻ります');
}
$('demoBtn').addEventListener('click', runDemo);
// 速さの切り替え（1.0／1.5／2.0）
function setPace(v) {
  if (!PACES.includes(v)) return;
  paceSel = v; PACE = v * PACE_BASE;
  try { localStorage.setItem('office-pace-v2', String(v)); } catch (e) {}
  document.querySelectorAll('#speedSw button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.pace) === v)));
  demoTitle();
}
document.querySelectorAll('#speedSw button').forEach(b => b.addEventListener('click', () => { setPace(Number(b.dataset.pace)); toast(`速さ ${b.textContent} 倍（この端末に保存。次に開いても同じ速さ）`); }));
setPace(paceSel);
$('demoStop').addEventListener('click', () => stopDemo());
if (qs.has('demo')) setTimeout(runDemo, 2500); // URL に ?demo を付けると、開いてすぐデモを始める

preload().then(start);
})();

/* ---------- 字の重なりの点検（2026-12-15） ----------
   ルーティンの「毎週・毎月」で、時刻（例「月 19:00頃」）が決まった幅（4.8em）に入りきらず、隣の名前に重なっていた。
   同じことが起きないよう、ページの欄をすべて開いて「兄弟の箱が重なっていないか」「1行の字が箱からはみ出していないか」を調べる。
   ?check を付けて開くと、全部のタブを順に開いて調べ、結果を <pre id="layoutCheck"> に書く（tools/check_layout.sh が読む） */
function layoutCheck() {
  const out = [], seen = new Set();
  const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const name = e => (e.id ? '#' + e.id : e.tagName.toLowerCase() + (e.classList.length ? '.' + [...e.classList].join('.') : ''));
  const where = e => { const c = e.closest('.card, .top, .win-tabs'); return (c ? name(c) + ' ' : '') + name(e); };
  document.querySelectorAll('.card, .top, .win-tabs').forEach(card => {
    if (!vis(card)) return;
    [card, ...card.querySelectorAll('*')].forEach(p => {
      if (p.closest('svg') || p.closest('canvas')) return;
      const kids = [...p.children].filter(k => vis(k) && !/absolute|fixed/.test(getComputedStyle(k).position) && k.tagName !== 'svg');
      for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
        const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 2 && oy > 2) { const k = '重なり ' + where(kids[i]) + ' × ' + name(kids[j]); if (!seen.has(k)) { seen.add(k); out.push(`${k}（${Math.round(ox)}×${Math.round(oy)}px）「${(kids[i].textContent || '').trim().slice(0, 16)}」`); } }
      }
      const cs = getComputedStyle(p);
      if (vis(p) && cs.whiteSpace === 'nowrap' && cs.overflowX === 'visible' && p.scrollWidth > p.clientWidth + 2 && p.clientWidth > 0) {
        const k = 'はみ出し ' + where(p); if (!seen.has(k)) { seen.add(k); out.push(`${k}（${p.scrollWidth - p.clientWidth}px）「${p.textContent.trim().slice(0, 16)}」`); }
      }
    });
  });
  return out;
}
async function layoutCheckAll() {
  const res = [], wait = ms => new Promise(r => setTimeout(r, ms));
  document.querySelectorAll('details').forEach(d => { d.open = true; });
  const wins = [...document.querySelectorAll('.panel.win')];
  if (!wins.length) { await wait(300); res.push(...layoutCheck()); }
  for (const P of wins) for (const b of [...P.querySelectorAll('.win-tab')].filter(b => !b.hidden)) {
    b.click(); await wait(250); document.querySelectorAll('details').forEach(d => { d.open = true; }); await wait(150);
    layoutCheck().forEach(x => { if (!res.includes(x)) res.push(x); });
  }
  return res;
}
window.__officeKit.layoutCheck = layoutCheck; window.__officeKit.layoutCheckAll = layoutCheckAll;
if (new URLSearchParams(location.search).has('check')) setTimeout(async () => {
  const r = await layoutCheckAll(), pre = document.createElement('pre'); pre.id = 'layoutCheck'; pre.hidden = true;
  pre.textContent = `LAYOUT-CHECK ${innerWidth}px ${r.length}件\n` + r.join('\n') + '\nLAYOUT-CHECK-END'; document.body.appendChild(pre);
}, 3500);
