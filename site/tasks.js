/* みんなのオフィス：タスク（Supabase）
   - だれでも一覧を見られる。追加・完了チェック・削除はログインした人（名簿に入っている共用アカウント）だけ（RLS で守る）
   - ライブラリは使わず、Supabase の REST・Auth・Realtime を直接呼ぶ
   - 変化は Realtime ですぐ届く（つながらないときは30秒ごとに読み直す）
   - app.js のあとに読み込む（app.js が渡す window.__officeKit を使う） */
(() => {
  const SB = window.OFFICE_CONFIG && window.OFFICE_CONFIG.supabase;
  const K = window.__officeKit;
  if (!SB || !SB.url || !SB.key || !K) return; // 設定がなければ従来どおり state.json のタスクを出す
  const { $, el, CAST, nameOf } = K;
  const KEY = 'trust-office-session';
  const POLL_MS = 30000, POLL_LIVE_MS = 120000, DONE_SHOWN = 3;
  let session = load(), tasks = null, loadError = false, busy = false, formOpen = false, msg = '', showAllDone = false;
  let live = false, formKey = '';
  const popped = new Map(); // id → 光らせる期限

  /* ---------- ログインの保存 ---------- */
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } }
  function save(s) { session = s; if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); }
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
    return r.status === 204 || r.status === 201 ? null : r.json();
  }

  /* ---------- 読み直しと、変化へのキャラの反応 ---------- */
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const next = await api('office_tasks?select=id,assignee,body,done,due,created_at,done_at&order=created_at.desc&limit=100');
        if (tasks) react(tasks, next);
        tasks = next; loadError = false;
      } catch (e) { loadError = true; console.warn('タスクを読めませんでした', e); }
      refreshing = null; render();
    })();
    return refreshing;
  }
  const short = s => (s.length > 14 ? s.slice(0, 14) + '…' : s);
  function react(prev, next) {
    const before = new Map(prev.map(t => [t.id, t]));
    const lines = [];
    next.forEach(t => {
      const o = before.get(t.id);
      if (!o) lines.push([t, `了解！「${short(t.body)}」やります`]);
      else if (!o.done && t.done) lines.push([t, `「${short(t.body)}」できました！`]);
      else return;
      popped.set(t.id, Date.now() + 2500);
    });
    // 一度にたくさん変わったときは、最初の2件だけしゃべる
    lines.slice(0, 2).forEach(([t, text], i) => setTimeout(() => { try { K.say(t.assignee, text); } catch (e) { /* 演出は失敗してよい */ } }, i * 1800));
  }

  /* ---------- Realtime（Phoenix の WebSocket）：変化があれば読み直す ---------- */
  let ws = null, hb = null, retry = 0, ref = 0;
  function connect() {
    if (!('WebSocket' in window)) return;
    const u = SB.url.replace(/^http/, 'ws') + `/realtime/v1/websocket?apikey=${encodeURIComponent(SB.key)}&vsn=1.0.0`;
    try { ws = new WebSocket(u); } catch (e) { return; }
    const send = (topic, event, payload) => ws.readyState === 1 && ws.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
    ws.onopen = async () => {
      const t = session ? await token() : null;
      const payload = { config: { broadcast: { self: false }, presence: { key: '' }, postgres_changes: [{ event: '*', schema: 'public', table: 'office_tasks' }] } };
      if (t) payload.access_token = t;
      send('realtime:office-tasks', 'phx_join', payload);
      clearInterval(hb); hb = setInterval(() => send('phoenix', 'heartbeat', {}), 25000);
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.event === 'phx_reply' && m.topic === 'realtime:office-tasks') {
        const ok = m.payload && m.payload.status === 'ok';
        if (ok && !live) { live = true; retry = 0; refresh(); }
        if (!ok) console.warn('Realtime に入れませんでした', m.payload);
      } else if (m.event === 'postgres_changes' || m.event === 'INSERT' || m.event === 'UPDATE' || m.event === 'DELETE') {
        refresh();
      } else if (m.event === 'phx_error' || m.event === 'phx_close') { live = false; }
    };
    ws.onclose = () => {
      live = false; clearInterval(hb);
      const wait = Math.min(60000, 2000 * 2 ** retry++);
      setTimeout(connect, wait);
    };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* なにもしない */ } };
  }

  /* ---------- ログイン・ログアウト・書き込み ---------- */
  async function login(email, password) {
    const r = await fetch(`${SB.url}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!r.ok) throw new Error('login');
    save(pick(await r.json()));
  }
  async function logout() {
    const t = session && session.access_token;
    save(null);
    if (t) fetch(`${SB.url}/auth/v1/logout`, { method: 'POST', headers: { apikey: SB.key, Authorization: `Bearer ${t}` } }).catch(() => {});
  }
  async function act(fn, okMsg) {
    if (busy) return false; busy = true; msg = ''; render();
    let ok = true;
    try { await fn(); msg = okMsg || ''; }
    catch (e) {
      ok = false;
      msg = e.message === 'login' ? 'メールかパスワードが違います'
        : e.message === '401' || e.message === '403' ? '書き込みが許可されていません（名簿に入っていないか、ログインが切れています）'
        : e.message === '400' ? '入力を確かめてください（やることは80字まで）'
        : 'うまくいきませんでした。通信を確かめて、もう一度試してください';
    }
    busy = false; await refresh();
    if (msg) setTimeout(() => { if (msg === (okMsg || '')) { msg = ''; render(); } }, 3000);
    return ok;
  }

  /* ---------- 表示 ---------- */
  const todayJst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
  function fmtDue(d) {
    if (!d) return '';
    const t = todayJst();
    if (d === t) return '今日まで';
    const tm = new Date(Date.parse(t) + 864e5).toISOString().slice(0, 10);
    if (d === tm) return '明日まで';
    const [, m, dd] = d.split('-'); return `${+m}/${+dd}まで`;
  }
  const overdue = d => d && d < todayJst();

  // 入力欄は、ログイン状態が変わったときだけ作り直す（打っている途中の文字が消えないように）
  function renderForms(box, inn) {
    const key = inn ? 'add' : formOpen ? 'login' : 'none';
    if (key === formKey && box.childElementCount) { box.querySelectorAll('button').forEach(b => { b.disabled = busy; }); return; }
    formKey = key; box.textContent = '';
    if (key === 'login') {
      const f = el('form', 'tform'); f.autocomplete = 'on';
      const em = el('input'); em.type = 'email'; em.placeholder = 'メールアドレス'; em.required = true; em.autocomplete = 'username';
      const pw = el('input'); pw.type = 'password'; pw.placeholder = 'パスワード'; pw.required = true; pw.autocomplete = 'current-password';
      const go = el('button', 'tbtn primary', 'ログイン'); go.type = 'submit';
      f.append(em, pw, go);
      f.onsubmit = ev => { ev.preventDefault(); act(async () => { await login(em.value.trim(), pw.value); formOpen = false; reconnect(); }, 'ログインしました'); };
      box.appendChild(f);
      setTimeout(() => em.focus(), 0);
    } else if (key === 'add') {
      const f = el('form', 'tform add');
      const body = el('input'); body.placeholder = 'やること（80字まで）'; body.maxLength = 80; body.required = true; body.setAttribute('aria-label', 'やること');
      const who = el('select'); who.setAttribute('aria-label', '担当');
      CAST.forEach(c => { const o = el('option', null, c.name); o.value = c.id; who.appendChild(o); });
      who.value = localStorage.getItem('trust-office-last-who') || 'minitaku';
      const due = el('input'); due.type = 'date'; due.setAttribute('aria-label', '期限（なくてもよい）'); due.title = '期限（なくてもよい）';
      const go = el('button', 'tbtn primary', '追加'); go.type = 'submit';
      f.append(body, who, due, go);
      f.onsubmit = async ev => {
        ev.preventDefault(); const text = body.value.trim(); if (!text) { body.focus(); return; }
        localStorage.setItem('trust-office-last-who', who.value);
        const ok = await act(() => api('office_tasks', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ assignee: who.value, body: text, due: due.value || null }) }), '追加しました');
        if (ok) { body.value = ''; due.value = ''; body.focus(); }
      };
      box.appendChild(f);
    }
  }
  function reconnect() { live = false; if (ws) { try { ws.close(); } catch (e) { /* なにもしない */ } } }

  // 文を直す：Enter か欄の外を押すと保存、Esc でやめる
  function startEdit(li, title, tk) {
    const inp = el('input', 'tedit'); inp.value = tk.body; inp.maxLength = 80; inp.setAttribute('aria-label', 'やることを直す');
    li.replaceChild(inp, title); inp.focus(); inp.select();
    let done = false;
    const finish = save => {
      if (done) return; done = true;
      inp.classList.remove('tedit'); inp.blur(); // 直し終わったら、一覧を作り直せるようにする
      const text = inp.value.trim();
      if (!save || !text || text === tk.body) { render(); return; }
      act(() => api(`office_tasks?id=eq.${tk.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ body: text }) }), '直しました');
    };
    inp.onkeydown = ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
  }
  function row(tk, inn) {
    const li = el('li', 'task' + (tk.done ? ' done' : '') + ((popped.get(tk.id) || 0) > Date.now() ? ' pop' : ''));
    const chk = el(inn ? 'button' : 'span', 'check', tk.done ? '✓' : '');
    if (inn) {
      chk.type = 'button'; chk.disabled = busy;
      chk.setAttribute('aria-label', `「${tk.body}」を${tk.done ? '未完了に戻す' : '完了にする'}`);
      chk.onclick = () => act(() => api(`office_tasks?id=eq.${tk.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ done: !tk.done, done_at: tk.done ? null : new Date().toISOString() }) }));
    }
    li.appendChild(chk);
    const title = el(inn && !tk.done ? 'button' : 'span', 'task-title', tk.body);
    if (inn && !tk.done) {
      title.type = 'button'; title.title = '押すと文を直せます'; title.classList.add('editable');
      title.onclick = () => startEdit(li, title, tk);
    }
    li.appendChild(title);
    if (tk.due && !tk.done) li.appendChild(el('span', 'due' + (overdue(tk.due) ? ' late' : ''), overdue(tk.due) ? `${fmtDue(tk.due).replace('まで', '')}期限切れ` : fmtDue(tk.due)));
    li.appendChild(el('span', 'chip', nameOf(tk.assignee)));
    if (inn) {
      const del = el('button', 'tdel', '×'); del.type = 'button'; del.disabled = busy;
      del.setAttribute('aria-label', `「${tk.body}」を削除`);
      del.onclick = () => { if (confirm(`「${tk.body}」を削除しますか？（元に戻せません）`)) act(() => api(`office_tasks?id=eq.${tk.id}`, { method: 'DELETE' }), '削除しました'); };
      li.appendChild(del);
    }
    return li;
  }

  function render() {
    const ul = $('tasks'); if (!ul) return;
    const inn = !!session;
    let box = $('taskForms');
    if (!box) { box = el('div', 'tforms'); box.id = 'taskForms'; ul.parentNode.insertBefore(box, ul); }
    const head = $('taskTools'), note = $('taskNote');
    const open = tasks ? tasks.filter(t => !t.done) : [];
    if (note) note.textContent = (tasks ? `残り${open.length}件・` : '') + (inn ? 'ログイン中' : '表示のみ');
    if (head) {
      head.textContent = '';
      const b = el('button', 'tbtn', inn ? 'ログアウト' : formOpen ? '閉じる' : 'ログイン'); b.type = 'button';
      b.onclick = () => { if (inn) { logout(); reconnect(); msg = ''; } else formOpen = !formOpen; render(); };
      head.appendChild(b);
    }
    renderForms(box, inn);
    if (document.activeElement && document.activeElement.classList.contains('tedit')) return; // 直している途中は消さない

    ul.textContent = '';
    if (msg) ul.appendChild(el('li', 'tmsg', msg));
    if (tasks === null) ul.appendChild(el('li', 'empty', loadError ? 'タスクを読み込めませんでした' : '読み込み中…'));
    else {
      // 期限が近い順（期限なしは後ろ）、同じなら新しい順
      const sorted = open.slice().sort((a, b) => (a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : b.created_at < a.created_at ? -1 : 1);
      if (!sorted.length) ul.appendChild(el('li', 'empty', inn ? 'いまはタスクがありません。上の欄から追加できます' : 'いまはタスクがありません'));
      sorted.forEach(tk => ul.appendChild(row(tk, inn)));
      const done = tasks.filter(t => t.done).sort((a, b) => (b.done_at || '') < (a.done_at || '') ? -1 : 1);
      if (done.length) {
        const shown = showAllDone ? done : done.slice(0, DONE_SHOWN);
        shown.forEach(tk => ul.appendChild(row(tk, inn)));
        if (done.length > DONE_SHOWN) {
          const li = el('li', 'tmore'); const b = el('button', 'tlink', showAllDone ? '完了したタスクをたたむ' : `完了したタスクをすべて見る（${done.length}件）`);
          b.type = 'button'; b.onclick = () => { showAllDone = !showAllDone; render(); };
          li.appendChild(b); ul.appendChild(li);
        }
      }
    }
    // るるが自動で数える行（未着手の依頼書 N件 など）は、読むだけで下に出す
    (K.getState().tasks || []).filter(t => /依頼書/.test(t.title)).forEach(tk => {
      const li = el('li', 'task auto');
      li.appendChild(el('span', 'check auto', '・'));
      li.appendChild(el('span', 'task-title', tk.title));
      if (tk.who) li.appendChild(el('span', 'chip', nameOf(tk.who)));
      ul.appendChild(li);
    });
  }

  // 机に出す数（まだ終わっていない件数と、期限切れがあるか）
  function deskBadge(id) {
    if (!tasks) return null;
    const mine = tasks.filter(t => !t.done && t.assignee === id);
    return { open: mine.length, late: mine.some(t => overdue(t.due)) };
  }
  window.officeTasks = { enabled: true, render, refresh, deskBadge, get live() { return live; } };
  refresh();
  connect();
  let lastPoll = Date.now();
  setInterval(() => {
    if (document.hidden || busy) return;
    if (Date.now() - lastPoll < (live ? POLL_LIVE_MS : POLL_MS)) return;
    lastPoll = Date.now(); refresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
