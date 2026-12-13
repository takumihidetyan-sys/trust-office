/* みんなのオフィス：設定画面で決めたもの（キャラの名前・役割・チャットのアイコン、ルーティン）をオフィスに反映する
   - Supabase から読み、変化は Realtime ですぐ反映。読めないときは state.json の内容のまま
   - app.js・sb.js のあとに読み込む */
(() => {
  const S = window.officeSB, K = window.__officeKit;
  if (!S || !K) return;

  async function loadCharacters() {
    try {
      const rows = await S.api('office_characters?select=id,name,role,icon_path');
      K.applyCharacters(rows.map(r => ({ id: r.id, name: r.name, role: r.role, icon: r.icon_path ? S.publicUrl(r.icon_path) : null })));
    } catch (e) { console.warn('キャラの設定を読めませんでした', e); K.bootPart && K.bootPart('chars'); }
  }
  // 表の行を、app.js が使う { daily, weekly, monthly } の形にする
  function toRoutines(rows) {
    const out = { daily: [], weekly: [], monthly: [] };
    rows.forEach(r => {
      const x = { text: r.text };
      if (r.every_hour) x.every = 'hour'; else { x.time = r.time; if (r.approx) x.approx = true; }
      if (r.kind === 'weekly') x.weekday = r.weekday;
      if (r.kind === 'monthly') x.day = r.day;
      if (out[r.kind]) out[r.kind].push(x);
    });
    return out;
  }
  async function loadRoutines() {
    try { K.setRoutines(toRoutines(await S.api('office_routines?select=kind,weekday,day,time,approx,every_hour,text&order=id'))); }
    catch (e) { console.warn('ルーティンを読めませんでした', e); K.bootPart && K.bootPart('routines'); }
  }
  loadCharacters(); loadRoutines();
  S.subscribe('office_characters', loadCharacters);
  S.subscribe('office_routines', loadRoutines);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadCharacters(); loadRoutines(); } });
})();
