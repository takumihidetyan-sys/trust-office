/* みんなのオフィス：タスク（Supabase）
   - だれでも一覧を見られる。追加・完了チェック・削除はログインした2人だけ（RLS で守る）
   - ライブラリは使わず、Supabase の REST と Auth を fetch で直接呼ぶ
   - app.js のあとに読み込む（app.js が渡す window.__officeKit を使う） */
(() => {
  const SB = window.OFFICE_CONFIG && window.OFFICE_CONFIG.supabase;
  const K = window.__officeKit;
  if (!SB || !SB.url || !SB.key || !K) return; // 設定がなければ従来どおり state.json のタスクを出す
  const { $, el, CAST, nameOf } = K;
  const KEY = 'trust-office-session';
  const REFRESH_MS = 30000;
  let session = load(), tasks = null, loadError = false, busy = false, formOpen = false, msg = '';

  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } }
  function save(s) { session = s; if (s) localStorage.setItem(KEY, JSON.stringify(s)); else localStorage.removeItem(KEY); }

  async function token() {
    if (!session) return null;
    if (Date.now() / 1000 < session.expires_at - 60) return session.access_token;
    const r = await fetch(`${SB.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!r.ok) { save(null); return null; }
    const j = await r.json(); save(pick(j)); return session.access_token;
  }
  const pick = j => ({ access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600) });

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
    return r.status === 204 ? null : r.json();
  }

  async function refresh() {
    try {
      tasks = await api('office_tasks?select=id,assignee,body,done,due,created_at,done_at&order=done.asc,created_at.desc&limit=60');
      loadError = false;
    } catch (e) { loadError = true; console.warn('タスクを読めませんでした', e); }
    render();
  }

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
    if (busy) return; busy = true; msg = ''; render();
    try { await fn(); msg = okMsg || ''; }
    catch (e) { msg = e.message === 'login' ? 'メールかパスワードが違います' : e.message === '401' || e.message === '403' ? '書き込みが許可されていません。ログインし直してください' : 'うまくいきませんでした。もう一度試してください'; }
    busy = false; await refresh();
  }

  const fmtDue = d => { if (!d) return ''; const [, m, dd] = d.split('-'); return `${+m}/${+dd}まで`; };
  const overdue = d => d && d < new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

  function celebrate(tk) {
    try { K.say(tk.assignee, `「${tk.body.length > 14 ? tk.body.slice(0, 14) + '…' : tk.body}」できました！`); }
    catch (e) { /* 絵の演出は失敗しても気にしない */ }
  }

  function render() {
    const ul = $('tasks'); if (!ul) return;
    const head = $('taskTools'), note = $('taskNote');
    const inn = !!session;
    if (note) note.textContent = inn ? 'ログイン中' : '一覧の表示のみ';
    // 見出しの右：ログイン／ログアウト
    if (head) {
      head.textContent = '';
      const b = el('button', 'tbtn', inn ? 'ログアウト' : 'ログイン'); b.type = 'button';
      b.onclick = () => { if (inn) { logout(); formOpen = false; msg = ''; render(); } else { formOpen = !formOpen; render(); } };
      head.appendChild(b);
    }
    ul.textContent = '';
    // ログインの入力欄
    if (!inn && formOpen) {
      const f = el('form', 'tform'); f.autocomplete = 'on';
      const em = el('input'); em.type = 'email'; em.placeholder = 'メールアドレス'; em.required = true; em.autocomplete = 'username';
      const pw = el('input'); pw.type = 'password'; pw.placeholder = 'パスワード'; pw.required = true; pw.autocomplete = 'current-password';
      const go = el('button', 'tbtn primary', busy ? '…' : 'ログイン'); go.type = 'submit'; go.disabled = busy;
      f.append(em, pw, go);
      f.onsubmit = ev => { ev.preventDefault(); act(async () => { await login(em.value.trim(), pw.value); formOpen = false; }, 'ログインしました'); };
      ul.appendChild(wrapLi(f));
    }
    // 追加の入力欄（ログイン中だけ）
    if (inn) {
      const f = el('form', 'tform add');
      const who = el('select'); who.setAttribute('aria-label', '担当');
      CAST.forEach(c => { const o = el('option', null, c.name); o.value = c.id; who.appendChild(o); });
      who.value = render.lastWho || 'minitaku';
      const body = el('input'); body.placeholder = 'やること（80字まで）'; body.maxLength = 80; body.required = true;
      const due = el('input'); due.type = 'date'; due.setAttribute('aria-label', '期限（なくてもよい）');
      const go = el('button', 'tbtn primary', '追加'); go.type = 'submit'; go.disabled = busy;
      f.append(who, body, due, go);
      f.onsubmit = ev => {
        ev.preventDefault(); const text = body.value.trim(); if (!text) return;
        render.lastWho = who.value;
        act(() => api('office_tasks', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ assignee: who.value, body: text, due: due.value || null }) }));
      };
      ul.appendChild(wrapLi(f));
    }
    if (msg) ul.appendChild(el('li', 'tmsg', msg));

    if (tasks === null) { ul.appendChild(el('li', 'empty', loadError ? 'タスクを読み込めませんでした' : '読み込み中…')); }
    else if (!tasks.length) ul.appendChild(el('li', 'empty', 'いまはタスクがありません'));
    else tasks.forEach(tk => {
      const li = el('li', 'task' + (tk.done ? ' done' : ''));
      const chk = el(inn ? 'button' : 'span', 'check', tk.done ? '✓' : '');
      if (inn) {
        chk.type = 'button'; chk.disabled = busy;
        chk.setAttribute('aria-label', tk.done ? '未完了に戻す' : '完了にする');
        chk.onclick = () => act(async () => {
          await api(`office_tasks?id=eq.${tk.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ done: !tk.done, done_at: tk.done ? null : new Date().toISOString() }) });
          if (!tk.done) celebrate(tk);
        });
      }
      li.appendChild(chk);
      li.appendChild(el('span', 'task-title', tk.body));
      if (tk.due) li.appendChild(el('span', 'due' + (!tk.done && overdue(tk.due) ? ' late' : ''), fmtDue(tk.due)));
      li.appendChild(el('span', 'chip', nameOf(tk.assignee)));
      if (inn) {
        const del = el('button', 'tdel', '×'); del.type = 'button'; del.disabled = busy;
        del.setAttribute('aria-label', `「${tk.body}」を削除`);
        del.onclick = () => { if (confirm(`「${tk.body}」を削除しますか？（元に戻せません）`)) act(() => api(`office_tasks?id=eq.${tk.id}`, { method: 'DELETE' }), '削除しました'); };
        li.appendChild(del);
      }
      ul.appendChild(li);
    });
    // るるが自動で数える行（未着手の依頼書 N件 など）は、読むだけで下に出す
    (K.getState().tasks || []).filter(t => /依頼書/.test(t.title)).forEach(tk => {
      const li = el('li', 'task auto');
      li.appendChild(el('span', 'check auto', '・'));
      li.appendChild(el('span', 'task-title', tk.title));
      if (tk.who) li.appendChild(el('span', 'chip', nameOf(tk.who)));
      ul.appendChild(li);
    });
  }
  const wrapLi = node => { const li = el('li', 'tform-row'); li.appendChild(node); return li; };

  window.officeTasks = { enabled: true, render, refresh };
  refresh();
  setInterval(() => { if (!document.hidden && !busy && !document.activeElement?.closest?.('.tform')) refresh(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
