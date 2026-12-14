/* みんなのオフィス：タスク（Supabase）
   - だれでも一覧を見られる。追加・完了チェック・削除はログインした人（名簿に入っている共用アカウント）だけ（RLS で守る）
   - Supabase へのつなぎ方は sb.js（window.officeSB）。変化は Realtime ですぐ届く（つながらないときは30秒ごとに読み直す）
   - app.js のあとに読み込む（app.js が渡す window.__officeKit を使う） */
(() => {
  const S = window.officeSB;
  const K = window.__officeKit;
  if (!S || !K) return; // 設定がなければ従来どおり state.json のタスクを出す
  const { $, el, CAST, nameOf } = K;
  const elP = K.elP || el; // 説明文は文節で折り返す
  const api = S.api;
  const POLL_MS = 30000, POLL_LIVE_MS = 120000, DONE_SHOWN = 3;
  let tasks = null, loadError = false, busy = false, formOpen = false, msg = '', showAllDone = false, formKey = '';
  const popped = new Map(); // id → 光らせる期限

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

  /* ---------- 書き込み ---------- */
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
      f.onsubmit = ev => { ev.preventDefault(); act(async () => { await S.login(em.value.trim(), pw.value); formOpen = false; }, 'ログインしました'); };
      box.appendChild(f);
      setTimeout(() => em.focus(), 0);
    } else if (key === 'add') {
      const f = el('form', 'tform add');
      const body = el('input'); body.placeholder = 'やること（80字まで）'; body.maxLength = 80; body.required = true; body.setAttribute('aria-label', 'やること');
      const who = el('select'); who.setAttribute('aria-label', '担当');
      CAST.forEach(c => { const o = el('option', null, nameOf(c.id)); o.value = c.id; who.appendChild(o); });
      who.classList.add('twho');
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
    const title = elP(inn && !tk.done ? 'button' : 'span', 'task-title', tk.body);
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
    const inn = S.loggedIn;
    let box = $('taskForms');
    if (!box) { box = el('div', 'tforms'); box.id = 'taskForms'; ul.parentNode.insertBefore(box, ul); }
    // 担当の選び先は、設定画面の名前にそろえる（名前があとから読み込まれても直す）
    box.querySelectorAll('select.twho option').forEach(o => { const n = nameOf(o.value); if (o.textContent !== n) o.textContent = n; });
    const head = $('taskTools'), note = $('taskNote');
    const open = tasks ? tasks.filter(t => !t.done) : [];
    // 数え方：タスク欄で足したものの残り＋MOCの未着手の依頼書（自動で数える）
    const cnt = (arr) => arr.reduce((n, t) => n + (parseInt((String(t.title).match(/(\d+)件/) || [])[1], 10) || 1), 0);
    const mocAll = (K.getState().tasks || []).filter(t => /依頼書/.test(t.title));
    // 件数は、棚の札と同じ数（state.json の moc_pending / moc_working）を正にする。古い state.json のときだけ行から数える
    const stt = K.getState().status || {};
    const mocW = stt.moc_working != null ? stt.moc_working : cnt(mocAll.filter(t => t.status === 'doing'));
    const mocN = stt.moc_pending != null ? stt.moc_pending : mocAll.filter(t => t.status !== 'doing').reduce((n, t) => n + (parseInt((String(t.title).match(/(\d+)件/) || [])[1], 10) || 1), 0);
    // 「この欄で足したタスクの残り」と「MOCの未着手の依頼書」は別のもの。足し算に見えないよう、分けて書く
    if (note) note.title = '「この欄の残り」＝ここで足したタスクのうち終わっていない数。「未着手の依頼書」＝MOCフォルダの未着手の指示書の数（承認待ちの棚と同じ数。日報の「届いた依頼書」は今日届いた数）';
    if (note) note.textContent = [tasks ? `この欄の残り${open.length}件` : '', mocN ? `未着手の依頼書${mocN}件` : '', mocW ? `作業中${mocW}件` : '', inn ? 'ログイン中' : '表示のみ'].filter(Boolean).join('・');
    if (head) {
      head.textContent = '';
      const b = el('button', 'tbtn', inn ? 'ログアウト' : formOpen ? '閉じる' : 'ログイン'); b.type = 'button';
      b.onclick = () => { if (inn) { S.logout(); msg = ''; } else formOpen = !formOpen; render(); };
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
    const autoRows = (K.getState().tasks || []).filter(t => /依頼書/.test(t.title));
    // 数の説明は欄に書かず、見出しの数にマウスを乗せたときに出す（2026-12-15 たくみ「この文言いる？」）
    autoRows.forEach(tk => {
      const li = el('li', 'task auto');
      li.appendChild(el('span', 'check auto', '・'));
      li.appendChild(elP('span', 'task-title', tk.title));
      if (tk.who) li.appendChild(el('span', 'chip', nameOf(tk.who)));
      if (tk.status === 'doing') li.appendChild(el('span', 'chip doing', '作業中'));
      ul.appendChild(li);
    });
  }

  // 机に出す数（まだ終わっていない件数と、期限切れがあるか）
  function deskBadge(id) {
    if (!tasks) return null;
    const mine = tasks.filter(t => !t.done && t.assignee === id);
    return { open: mine.length, late: mine.some(t => overdue(t.due)) };
  }
  // その日（日本時間 YYYY-MM-DD）に終えたタスクの数（日報用）
  function doneOn(ymd) {
    if (!tasks) return null;
    return tasks.filter(t => t.done && t.done_at && new Date(Date.parse(t.done_at) + 9 * 3600e3).toISOString().slice(0, 10) === ymd).length;
  }
  window.officeTasks = { enabled: true, render, refresh, deskBadge, doneOn, get live() { return S.live; } };
  refresh();
  S.subscribe('office_tasks', () => refresh());
  S.onAuth(() => render());
  let lastPoll = Date.now();
  setInterval(() => {
    if (document.hidden || busy) return;
    if (Date.now() - lastPoll < (S.live ? POLL_LIVE_MS : POLL_MS)) return;
    lastPoll = Date.now(); refresh();
  }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
