/* みんなのオフィス：BGM
   - 音のファイルは使わず、ブラウザの中（Web Audio）で曲を組み立てて鳴らす。著作権の心配がない
   - ブラウザは押すまで音を出せないので、ヘッダーの「♪」を押したときだけ流れる（はじめは止まっている）
   - オフィスの時刻で雰囲気が変わる：朝（さわやか）／作業（落ち着いたローファイ）／昼休み（明るめ）／イベント（にぎやか）／夜（ゆったり）
     切り替わりは小節の頭で、少しずつ音量を入れ替える
   - 音量はこの端末に覚えておく。タブを隠したら止め、戻したら続きから鳴らす
   - app.js のあとに読み込む（window.__officeKit の時刻を使う。1日デモや ?time= のときも、その時刻の曲になる） */
(() => {
  const kit = window.__officeKit;
  const btn = document.getElementById('bgmBtn'), vol = document.getElementById('bgmVol');
  if (!kit || !kit.world || !btn) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) { btn.hidden = true; if (vol) vol.hidden = true; return; }
  const W = kit.world;
  const VKEY = 'office.bgm.vol.v1';
  let volume = Math.min(1, Math.max(0, Number(localStorage.getItem(VKEY) ?? 0.5)));
  if (!isFinite(volume)) volume = 0.5;

  /* ---------- 曲の決まり（雰囲気ごと） ----------
     chords：1小節ごとのコード（MIDI の音の高さ）。4小節で1周
     drums：k＝バスドラム、h＝ハイハット、c＝手拍子。16分音符の16マスで、'x' のところで鳴らす */
  const MOODS = {
    morning: { label: '朝の曲', bpm: 94, swing: 0, tone: 2600, keys: 'ep', bell: 0.55, bass: 'pulse',
      chords: [[53, 57, 60, 64], [48, 55, 59, 64], [50, 57, 60, 65], [46, 53, 57, 62]],
      drums: { k: 'x.......x.......', h: '..x...x...x...x.', c: '................' } },
    work: { label: '作業の曲', bpm: 74, swing: 0.16, tone: 1500, keys: 'ep', bell: 0.18, bass: 'soft',
      chords: [[53, 56, 60, 63, 67], [46, 50, 56, 60, 62], [51, 55, 58, 62, 65], [48, 51, 55, 58, 62]],
      drums: { k: 'x.........x.....', h: '..x...x...x...xx', c: '................' } },
    lunch: { label: '昼休みの曲', bpm: 104, swing: 0.1, tone: 2400, keys: 'ep', bell: 0.5, bass: 'pulse',
      chords: [[48, 52, 55, 59], [45, 52, 55, 60], [41, 48, 53, 57], [43, 50, 55, 59]],
      drums: { k: 'x.......x.x.....', h: '..x...x...x...x.', c: '....x.......x...' } },
    party: { label: 'イベントの曲', bpm: 116, swing: 0, tone: 3200, keys: 'ep', bell: 0.7, bass: 'pulse',
      chords: [[48, 52, 55, 60], [43, 50, 55, 59], [45, 52, 55, 60], [41, 48, 53, 57]],
      drums: { k: 'x...x...x...x...', h: '..x...x...x...x.', c: '....x.......x...' } },
    night: { label: '夜の曲', bpm: 58, swing: 0, tone: 1100, keys: 'pad', bell: 0.22, bass: 'none',
      chords: [[45, 52, 55, 59, 60], [41, 48, 52, 55, 57], [48, 52, 55, 59, 62], [43, 50, 55, 57, 59]],
      drums: { k: '................', h: '................', c: '................' } },
  };
  // いまの時刻の雰囲気（夜モードに切り替えているときも夜の曲）
  function moodNow() {
    try {
      const t = W.time();
      if (W.isDark(t)) return 'night';
      const sp = W.special && W.special();
      if (sp && sp.start <= t.min && t.min < sp.end) return 'party';
      if (t.min >= 12 * 60 && t.min < 13 * 60) return 'lunch';
      if (t.min < 11 * 60) return 'morning';
      return 'work';
    } catch (e) { return 'work'; }
  }

  /* ---------- 音を作る部品 ---------- */
  let ctx = null, analyser = null, master, toneF, verbIn, noiseBuf, playing = false, timer = 0;
  let mood = 'work', bar = 0, step = 0, nextAt = 0, moodGain = null, rnd = 1;
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };

  function setup() {
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = 0;
    toneF = ctx.createBiquadFilter(); toneF.type = 'lowpass'; toneF.frequency.value = 1800; toneF.Q.value = 0.4;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -18; comp.ratio.value = 3;
    toneF.connect(comp); comp.connect(master); master.connect(ctx.destination);
    analyser = ctx.createAnalyser(); analyser.fftSize = 1024; master.connect(analyser); // 確かめ用（音が出ているか）
    // 残響のかわりに、やわらかいやまびこ（ディレイ）
    verbIn = ctx.createGain(); verbIn.gain.value = 0.28;
    const dl = ctx.createDelay(1); dl.delayTime.value = 0.33;
    const fb = ctx.createGain(); fb.gain.value = 0.38;
    const dlf = ctx.createBiquadFilter(); dlf.type = 'lowpass'; dlf.frequency.value = 1400;
    verbIn.connect(dl); dl.connect(dlf); dlf.connect(fb); fb.connect(dl); dlf.connect(toneF);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    newMoodBus();
  }
  // 雰囲気ごとの音量のつまみ（切り替えのときに、古いほうを下げて新しいほうを上げる）
  function newMoodBus() {
    const g = ctx.createGain(); g.gain.value = 0; g.connect(toneF); g.connect(verbIn);
    const old = moodGain; moodGain = g;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 2.5);
    if (old) { old.gain.cancelScheduledValues(t); old.gain.setValueAtTime(old.gain.value, t); old.gain.linearRampToValueAtTime(0, t + 2.5); setTimeout(() => old.disconnect(), 3200); }
  }
  function env(g, t, a, peak, d, sus, r, len) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(peak * sus, t + a, d);
    g.gain.setTargetAtTime(0.0001, t + len, r);
  }
  // エレピ（三角波＋1オクターブ上の正弦波を少し）
  function ep(m, t, len, v) {
    const g = ctx.createGain(); env(g, t, 0.012, v, 0.35, 0.35, 0.25, len); g.connect(moodGain);
    [['triangle', 1, 1], ['sine', 2, 0.25]].forEach(([type, mul, lv]) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = hz(m) * mul; o.detune.value = (rand() - 0.5) * 8;
      const gg = ctx.createGain(); gg.gain.value = lv; o.connect(gg); gg.connect(g); o.start(t); o.stop(t + len + 1.5);
    });
  }
  // 夜のパッド（ゆっくり立ち上がる、やわらかい音）
  function pad(m, t, len, v) {
    const g = ctx.createGain(); env(g, t, 1.2, v, 1.5, 0.8, 1.2, len); g.connect(moodGain);
    [-6, 6].forEach(dt => { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(m); o.detune.value = dt; o.connect(g); o.start(t); o.stop(t + len + 5); });
  }
  // 鉄琴のような高い音（メロディ）
  function bell(m, t, v) {
    const g = ctx.createGain(); env(g, t, 0.004, v, 0.25, 0.0001, 0.2, 0.6); g.connect(moodGain);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(m); o.connect(g); o.start(t); o.stop(t + 1.6);
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = hz(m) * 3.01; const g2 = ctx.createGain(); g2.gain.value = 0.12; o2.connect(g2); g2.connect(g); o2.start(t); o2.stop(t + 0.5);
  }
  function bassNote(m, t, len, v) {
    const g = ctx.createGain(); env(g, t, 0.01, v, 0.2, 0.6, 0.08, len); g.connect(moodGain);
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = hz(m); o.connect(g); o.start(t); o.stop(t + len + 0.6);
  }
  function kick(t, v) {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sine';
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    o.connect(g); g.connect(moodGain); o.start(t); o.stop(t + 0.3);
  }
  function noise(t, v, freq, type, len) {
    const s = ctx.createBufferSource(); s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = type === 'bandpass' ? 1.2 : 0.7;
    const g = ctx.createGain(); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(f); f.connect(g); g.connect(moodGain); s.start(t, rand() * 0.5); s.stop(t + len + 0.02);
  }

  /* ---------- 16分音符ずつ、少し先まで予約して鳴らす ---------- */
  function playStep(M, s, t, sixteenth) {
    const chord = M.chords[bar % M.chords.length], barLen = sixteenth * 16;
    if (s === 0) {
      // 小節の頭：コード
      if (M.keys === 'pad') chord.forEach(m => pad(m + 12, t, barLen * 0.95, 0.05));
      else chord.forEach((m, i) => ep(m + 12, t + i * 0.012, sixteenth * 6, 0.07));
    }
    if (M.keys === 'ep' && (s === 10 || (M.bass === 'pulse' && s === 6)) && rand() < 0.7) chord.slice(1).forEach(m => ep(m + 12, t, sixteenth * 3, 0.045));
    // ベース
    if (M.bass === 'soft' && (s === 0 || s === 10)) bassNote(chord[0] - 12, t, sixteenth * (s ? 5 : 9), 0.22);
    if (M.bass === 'pulse' && s % 4 === 0) bassNote(chord[0] - 12 + (s === 12 && rand() < 0.4 ? 7 : 0), t, sixteenth * 3, 0.2);
    // ドラム
    if (M.drums.k[s] === 'x') kick(t, 0.5);
    if (M.drums.h[s] === 'x') noise(t, (s % 4 === 2 ? 0.05 : 0.03), 7500, 'highpass', 0.05);
    if (M.drums.c[s] === 'x') noise(t, 0.12, 1500, 'bandpass', 0.12);
    // メロディ：コードの音と、その上の五音音階から、雰囲気ごとの確率で
    if (s % 2 === 0 && rand() < M.bell * (s % 4 === 0 ? 1 : 0.5)) {
      const pool = chord.map(m => m + 24).concat([chord[0] + 26, chord[0] + 28, chord[0] + 31, chord[0] + 33]);
      bell(pool[Math.floor(rand() * pool.length)], t, M.keys === 'pad' ? 0.05 : 0.07);
    }
  }
  function tick() {
    if (!playing) return;
    while (nextAt < ctx.currentTime + 0.25) {
      if (step === 0) {
        const m = moodNow();
        if (m !== mood) { mood = m; bar = 0; newMoodBus(); toneF.frequency.setTargetAtTime(MOODS[mood].tone, ctx.currentTime, 1.2); label(); }
      }
      const M = MOODS[mood], sixteenth = 60 / M.bpm / 4;
      const sw = step % 2 === 1 ? M.swing * sixteenth : 0; // 裏の16分を少し遅らせて、はねる感じに
      playStep(M, step, nextAt + sw, sixteenth);
      nextAt += sixteenth;
      step = (step + 1) % 16; if (step === 0) bar++;
    }
  }

  /* ---------- ボタンと音量 ---------- */
  function label() {
    btn.setAttribute('aria-pressed', String(playing));
    btn.title = playing ? `BGM：${MOODS[mood].label}（押すと止める）` : 'BGMを流す（時間帯で曲の雰囲気が変わります）';
    btn.setAttribute('aria-label', playing ? `BGMを止める（いまは${MOODS[mood].label}）` : 'BGMを流す');
    const s = btn.querySelector('span'); if (s) s.textContent = playing ? MOODS[mood].label : 'BGM';
    if (vol) vol.hidden = !playing;
  }
  const level = () => Math.pow(volume, 1.6) * 0.9;
  async function start() {
    if (!ctx) setup();
    await ctx.resume();
    mood = moodNow(); bar = 0; step = 0; nextAt = ctx.currentTime + 0.08;
    toneF.frequency.value = MOODS[mood].tone;
    master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setTargetAtTime(level(), ctx.currentTime, 0.4);
    playing = true; clearInterval(timer); timer = setInterval(tick, 40); tick(); label();
  }
  function stop() {
    playing = false; clearInterval(timer); label();
    if (!ctx) return;
    master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
    setTimeout(() => { if (!playing && ctx) ctx.suspend(); }, 1200);
  }
  btn.addEventListener('click', () => { playing ? stop() : start().catch(() => {}); });
  if (vol) {
    vol.value = String(Math.round(volume * 100));
    vol.addEventListener('input', () => {
      volume = Number(vol.value) / 100; localStorage.setItem(VKEY, String(volume));
      if (ctx && playing) master.gain.setTargetAtTime(level(), ctx.currentTime, 0.08);
    });
  }
  // タブを隠したら止め、戻ったら続ける（電池と、ほかのタブの音を守る）
  document.addEventListener('visibilitychange', () => {
    if (!ctx || !playing) return;
    if (document.hidden) { clearInterval(timer); ctx.suspend(); }
    else ctx.resume().then(() => { nextAt = Math.max(nextAt, ctx.currentTime + 0.05); clearInterval(timer); timer = setInterval(tick, 40); });
  });
  label();
  window.__officeBgm = { moodNow, playing: () => playing, mood: () => mood, state: () => ctx && ctx.state,
    peak: () => { if (!analyser) return 0; const a = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(a); return Math.max(...a.map(Math.abs)); } };
})();
