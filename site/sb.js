/* みんなのオフィス：Supabase につなぐ部品（オフィスと設定画面で共通）
   - ライブラリは使わず、REST・Auth・Storage・Realtime を直接呼ぶ
   - ログインはこの端末に保存し、オフィスと設定画面で共有する
   - 使い方：window.officeSB（設定がなければ null） */
(() => {
  const SB = window.OFFICE_CONFIG && window.OFFICE_CONFIG.supabase;
  if (!SB || !SB.url || !SB.key) { window.officeSB = null; return; }
  const KEY = 'trust-office-session';
  const authCbs = [];
  let session = load();

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } }
  function save(s) {
    const was = !!session; session = s;
    if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY);
    if (was !== !!s) authCbs.forEach(f => { try { f(!!s); } catch (e) { console.warn(e); } });
  }
  // ほかのタブでログイン・ログアウトしたときも合わせる
  window.addEventListener('storage', ev => { if (ev.key === KEY) { const was = !!session; session = load(); if (was !== !!session) authCbs.forEach(f => f(!!session)); } });
  const pick = j => ({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600) });

  async function token() {
    if (!session) return null;
    if (Date.now() / 1000 < session.expires_at - 60) return session.access_token;
    const r = await fetch(`${SB.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    }).catch(() => null);
    if (!r) return session.access_token;          // 通信できないだけなら、ログインは消さない
    if (!r.ok) { save(null); return null; }
    save(pick(await r.json())); return session.access_token;
  }

  async function api(path, opt = {}) {
    const t = await token();
    const headers = Object.assign({ apikey: SB.key, 'Content-Type': 'application/json' }, opt.headers || {});
    if (t) headers.Authorization = `Bearer ${t}`;
    let r = await fetch(`${SB.url}/rest/v1/${path}`, Object.assign({}, opt, { headers }));
    if (r.status === 401 && t && !opt.method) { // ログインが切れていたら、ログアウトして読むだけにする
      save(null); delete headers.Authorization;
      r = await fetch(`${SB.url}/rest/v1/${path}`, Object.assign({}, opt, { headers }));
    }
    if (!r.ok) throw new Error(`${r.status}`);
    if (r.status === 204) return null;
    const txt = await r.text(); return txt ? JSON.parse(txt) : null;
  }

  async function login(email, password) {
    const r = await fetch(`${SB.url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!r.ok) throw new Error('login');
    save(pick(await r.json()));
    rtReconnect();
  }
  function logout() {
    const t = session && session.access_token;
    save(null); rtReconnect();
    if (t) fetch(`${SB.url}/auth/v1/logout`, { method: 'POST', headers: { apikey: SB.key, Authorization: `Bearer ${t}` } }).catch(() => {});
  }

  /* ---------- Storage（チャットのアイコン画像） ---------- */
  const publicUrl = path => `${SB.url}/storage/v1/object/public/office-icons/${path}`;
  async function upload(path, blob) {
    const t = await token(); if (!t) throw new Error('401');
    const r = await fetch(`${SB.url}/storage/v1/object/office-icons/${path}`, {
      method: 'POST', headers: { apikey: SB.key, Authorization: `Bearer ${t}`, 'Content-Type': blob.type, 'Cache-Control': '31536000' }, body: blob,
    });
    if (!r.ok) throw new Error(`${r.status}`);
  }
  async function removeFile(path) {
    const t = await token(); if (!t) return;
    await fetch(`${SB.url}/storage/v1/object/office-icons/${path}`, { method: 'DELETE', headers: { apikey: SB.key, Authorization: `Bearer ${t}` } }).catch(() => {});
  }

  /* ---------- Realtime：表が変わったら知らせる ---------- */
  const subs = {};   // 表の名前 → コールバックの配列
  let ws = null, hb = null, retry = 0, ref = 0, live = false, started = false;
  function subscribe(table, cb) {
    (subs[table] = subs[table] || []).push(cb);
    if (!started) { started = true; setTimeout(connect, 0); } else rtReconnect();
  }
  function connect() {
    if (!('WebSocket' in window) || !Object.keys(subs).length) return;
    const u = SB.url.replace(/^http/, 'ws') + `/realtime/v1/websocket?apikey=${encodeURIComponent(SB.key)}&vsn=1.0.0`;
    try { ws = new WebSocket(u); } catch (e) { return; }
    const sock = ws;
    const send = (topic, event, payload) => sock.readyState === 1 && sock.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
    sock.onopen = async () => {
      const t = session ? await token() : null;
      const payload = { config: { broadcast: { self: false }, presence: { key: '' },
        postgres_changes: Object.keys(subs).map(table => ({ event: '*', schema: 'public', table })) } };
      if (t) payload.access_token = t;
      send('realtime:office', 'phx_join', payload);
      clearInterval(hb); hb = setInterval(() => send('phoenix', 'heartbeat', {}), 25000);
    };
    sock.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.topic !== 'realtime:office') return;
      if (m.event === 'phx_reply') {
        const ok = m.payload && m.payload.status === 'ok';
        if (ok && !live) { live = true; retry = 0; Object.values(subs).flat().forEach(f => f('join')); }
        if (!ok) console.warn('Realtime に入れませんでした', m.payload);
      } else if (m.event === 'postgres_changes') {
        const table = m.payload && m.payload.data && m.payload.data.table;
        (table && subs[table] ? subs[table] : Object.values(subs).flat()).forEach(f => f('change'));
      } else if (m.event === 'phx_error' || m.event === 'phx_close') live = false;
    };
    sock.onclose = () => {
      if (sock !== ws) return;
      live = false; clearInterval(hb);
      setTimeout(connect, Math.min(60000, 2000 * 2 ** retry++));
    };
    sock.onerror = () => { try { sock.close(); } catch (e) { /* なにもしない */ } };
  }
  function rtReconnect() { live = false; if (ws) { const old = ws; ws = null; clearInterval(hb); try { old.close(); } catch (e) { /* なにもしない */ } setTimeout(connect, 300); } }

  window.officeSB = {
    url: SB.url, api, login, logout, token, upload, removeFile, publicUrl, subscribe,
    get loggedIn() { return !!session; }, get live() { return live; },
    onAuth(cb) { authCbs.push(cb); },
  };
})();
