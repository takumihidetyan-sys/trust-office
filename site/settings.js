/* みんなのオフィス：設定画面
   - キャラの名前・役割・チャットのアイコン、ルーティンを直す
   - 中身（キャラ・ルーティン）を見る・直すのは、ログインした名簿の人だけ。ログインしていないときはログインの欄だけ出す
     （保存は RLS でも守る。内部のIDは画面に出さない） */
(() => {
  const S = window.officeSB;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  if (!S) { document.querySelector('main').textContent = '設定の保存先がありません（config.js の supabase）'; return; }

  const ORDER = ['rascalulu', 'minitaku', 'chibishiba', 'claude', 'obsidian', 'chappy', 'gemini'];
  const WDS = ['月', '火', '水', '木', '金', '土', '日'];
  let chars = [], routines = [], pendingReload = false;

  function toast(text) {
    const t = $('toast'); t.textContent = text; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 3200);
  }
  const errText = e => e.message === 'login' ? 'メールかパスワードが違います'
    : e.message === '401' || e.message === '403' ? '保存が許可されていません（ログインし直してください）'
    : e.message === '400' || e.message === '413' ? '入力を確かめてください'
    : 'うまくいきませんでした。通信を確かめて、もう一度試してください';
  const can = () => S.loggedIn;
  const anyDirty = () => !!document.querySelector('.dirty, .rrow.new');

  /* ---------- ログイン ---------- */
  function renderAuth() {
    const box = $('authCard'); box.textContent = '';
    const row = el('div', 'auth');
    if (S.loggedIn) {
      row.append(el('span', 'state', 'ログイン中：直すことができます'));
      const out = el('button', 'tbtn', 'ログアウト'); out.type = 'button';
      out.onclick = () => { S.logout(); };
      row.append(out);
    } else {
      row.append(el('span', 'state off', '設定を見る・直すには、ログインしてください'));
      const f = el('form', 'auth'); f.style.flex = '1 1 100%';
      const em = el('input'); em.type = 'email'; em.placeholder = 'メールアドレス'; em.required = true; em.autocomplete = 'username';
      const pw = el('input'); pw.type = 'password'; pw.placeholder = 'パスワード'; pw.required = true; pw.autocomplete = 'current-password';
      const go = el('button', 'tbtn primary', 'ログイン'); go.type = 'submit';
      f.append(em, pw, go);
      f.onsubmit = async ev => {
        ev.preventDefault(); go.disabled = true;
        try { await S.login(em.value.trim(), pw.value); toast('ログインしました'); }
        catch (e) { toast(errText(e)); }
        go.disabled = false;
      };
      row.append(f);
    }
    box.append(row);
  }
  // ログインしていないときは、キャラとルーティンの欄を隠す（入力欄が並んで、直せそうに見えないように）
  function gate() {
    document.querySelectorAll('.need-login').forEach(x => { x.hidden = !can(); });
    if (can()) { loadChars(); loadRoutines(); } else { chars = []; routines = []; $('chars').textContent = ''; $('routines').textContent = ''; }
  }
  S.onAuth(() => { renderAuth(); gate(); });

  /* ---------- キャラ ---------- */
  async function loadChars() {
    try {
      const rows = await S.api('office_characters?select=id,name,role,icon_path');
      chars = ORDER.map(id => rows.find(r => r.id === id)).filter(Boolean);
    } catch (e) { $('chars').textContent = 'キャラの設定を読み込めませんでした'; return; }
    renderChars();
  }
  function avaBox(c, cls = 'char-ava') {
    const box = el('span', cls + (c.icon_path ? ' custom' : ''));
    const im = el('img'); im.alt = ''; im.src = c.icon_path ? S.publicUrl(c.icon_path) : `assets/sprites/${c.id}.png`;
    box.append(im); return box;
  }
  function renderChars() {
    const wrap = $('chars'); if (!chars.length) return;
    wrap.textContent = '';
    chars.forEach(c => {
      const row = el('div', 'char');
      row.append(avaBox(c));
      const fields = el('div', 'char-fields');
      const ln = el('label', null, '名前'); const name = el('input'); name.type = 'text'; name.maxLength = 12; name.value = c.name; ln.append(name);
      const lr = el('label', null, '役割'); const role = el('input'); role.type = 'text'; role.maxLength = 16; role.value = c.role || ''; lr.append(role);
      fields.append(ln, lr);
      const acts = el('div', 'char-actions');
      const save = el('button', 'tbtn primary', '保存'); save.type = 'button'; save.disabled = true;
      const pickB = el('label', 'tbtn file-btn', 'アイコンを変える'); const file = el('input'); file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp,image/gif'; pickB.append(file);
      const reset = el('button', 'tbtn', '元の絵に戻す'); reset.type = 'button'; reset.hidden = !c.icon_path;
      acts.append(save, pickB, reset);
      row.append(fields, acts);
      const ro = !can();
      [name, role, file].forEach(x => { x.disabled = ro; });
      if (ro) { pickB.classList.add('disabled'); pickB.style.opacity = '.5'; reset.disabled = true; }
      const dirty = () => { const d = name.value.trim() !== c.name || role.value.trim() !== (c.role || ''); row.classList.toggle('dirty', d); save.disabled = !d || !name.value.trim(); };
      name.oninput = dirty; role.oninput = dirty;
      save.onclick = async () => {
        save.disabled = true;
        try {
          await S.api(`office_characters?id=eq.${c.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ name: name.value.trim(), role: role.value.trim(), updated_at: new Date().toISOString() }) });
          c.name = name.value.trim(); c.role = role.value.trim(); row.classList.remove('dirty');
          toast(`${c.name} を保存しました`);
        } catch (e) { toast(errText(e)); dirty(); }
        flushReload();
      };
      file.onchange = async () => {
        const f = file.files && file.files[0]; file.value = '';
        if (!f) return;
        try {
          toast('画像を小さくしています…');
          const blob = await squareIcon(f, 160);
          const path = `${c.id}-${Date.now()}.${blob.type === 'image/webp' ? 'webp' : 'png'}`;
          await S.upload(path, blob);
          await S.api(`office_characters?id=eq.${c.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ icon_path: path, updated_at: new Date().toISOString() }) });
          if (c.icon_path) S.removeFile(c.icon_path);   // 前の画像は消す
          c.icon_path = path; toast(`${c.name} のアイコンを変えました`); renderChars();
        } catch (e) { toast(e.message === 'image' ? '画像を読めませんでした（PNG・JPEG・WebP を選んでください）' : errText(e)); }
      };
      reset.onclick = async () => {
        if (!confirm(`${c.name} のアイコンを元の絵に戻しますか？`)) return;
        try {
          await S.api(`office_characters?id=eq.${c.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ icon_path: null, updated_at: new Date().toISOString() }) });
          if (c.icon_path) S.removeFile(c.icon_path);
          c.icon_path = null; toast('元の絵に戻しました'); renderChars();
        } catch (e) { toast(errText(e)); }
      };
      wrap.append(row);
    });
  }
  // 画像を正方形に切り抜いて小さくする（WebP。使えないブラウザは PNG）
  function squareIcon(file, size) {
    return new Promise((resolve, reject) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        const s = Math.min(img.naturalWidth, img.naturalHeight);
        if (!s) return reject(new Error('image'));
        const cv = document.createElement('canvas'); cv.width = cv.height = size;
        const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
        g.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, size, size);
        cv.toBlob(b => b ? resolve(b) : reject(new Error('image')), 'image/webp', 0.9);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  /* ---------- ルーティン ---------- */
  async function loadRoutines() {
    try { routines = await S.api('office_routines?select=id,kind,weekday,day,time,approx,every_hour,text&order=id'); }
    catch (e) { $('routines').textContent = 'ルーティンを読み込めませんでした'; return; }
    renderRoutines();
  }
  const sortKey = r => (r.every_hour ? -1 : (r.kind === 'weekly' ? WDS.indexOf(r.weekday) * 1440 : r.kind === 'monthly' ? r.day * 1440 : 0) + (+r.time.slice(0, 2)) * 60 + (+r.time.slice(3)));
  function renderRoutines() {
    const wrap = $('routines'); wrap.textContent = '';
    [['daily', '毎日'], ['weekly', '毎週'], ['monthly', '毎月']].forEach(([kind, label]) => {
      const g = el('div', 'rgroup');
      const h = el('h3', null, label);
      const add = el('button', 'tbtn', '＋ 追加'); add.type = 'button'; add.disabled = !can();
      h.append(add); g.append(h);
      const list = el('div'); g.append(list);
      routines.filter(r => r.kind === kind).sort((a, b) => sortKey(a) - sortKey(b)).forEach(r => list.append(routineRow(r)));
      if (!routines.some(r => r.kind === kind)) list.append(el('p', 'hint', 'まだありません'));
      add.onclick = () => {
        const r = { id: null, kind, weekday: kind === 'weekly' ? '月' : null, day: kind === 'monthly' ? 1 : null, time: '09:00', approx: false, every_hour: false, text: '' };
        const row = routineRow(r); list.querySelector('.hint')?.remove(); list.append(row); row.querySelector('.rtext').focus();
      };
      wrap.append(g);
    });
  }
  function routineRow(r) {
    const row = el('div', 'rrow' + (r.id ? '' : ' new'));
    const ro = !can();
    let wd, day;
    if (r.kind === 'weekly') { wd = el('select'); WDS.forEach(w => { const o = el('option', null, w); o.value = w; wd.append(o); }); wd.value = r.weekday; wd.setAttribute('aria-label', '曜日'); row.append(wd); }
    if (r.kind === 'monthly') { day = el('input'); day.type = 'number'; day.min = 1; day.max = 31; day.value = r.day; day.setAttribute('aria-label', '日'); row.append(day, el('span', 'unit', '日')); }
    const time = el('input'); time.type = 'time'; time.value = r.time || '09:00'; time.setAttribute('aria-label', '時刻');
    const ap = el('label', 'chk'); const apc = el('input'); apc.type = 'checkbox'; apc.checked = r.approx; ap.append(apc, document.createTextNode('頃'));
    row.append(time, ap);
    let eh = null;
    if (r.kind === 'daily') { const l = el('label', 'chk'); eh = el('input'); eh.type = 'checkbox'; eh.checked = r.every_hour; l.append(eh, document.createTextNode('毎時')); row.append(l); }
    const text = el('input', 'rtext'); text.type = 'text'; text.maxLength = 40; text.value = r.text; text.placeholder = '作業名（40字まで）'; text.setAttribute('aria-label', '作業名');
    const save = el('button', 'tbtn primary', r.id ? '保存' : '追加'); save.type = 'button';
    const del = el('button', 'tdel', '×'); del.type = 'button'; del.setAttribute('aria-label', r.id ? `「${r.text}」を削除` : 'やめる');
    row.append(text, save, del);
    const inputs = [wd, day, time, apc, eh, text].filter(Boolean);
    const sync = () => { time.disabled = ro || (eh && eh.checked); apc.disabled = ro || (eh && eh.checked); };
    inputs.forEach(x => { x.disabled = ro; }); sync();
    save.disabled = ro || !!r.id; del.disabled = ro;
    const value = () => ({
      kind: r.kind, weekday: wd ? wd.value : null, day: day ? Math.max(1, Math.min(31, parseInt(day.value, 10) || 1)) : null,
      every_hour: !!(eh && eh.checked), time: eh && eh.checked ? null : (time.value || null), approx: eh && eh.checked ? false : apc.checked, text: text.value.trim(),
    });
    const changed = () => { const v = value(); return !r.id || v.weekday !== r.weekday || v.day !== r.day || v.every_hour !== r.every_hour || v.time !== r.time || v.approx !== r.approx || v.text !== r.text; };
    const onEdit = () => { sync(); if (r.id) { const d = changed(); row.classList.toggle('dirty', d); save.disabled = !d; } };
    inputs.forEach(x => { x.oninput = onEdit; x.onchange = onEdit; });
    save.onclick = async () => {
      const v = value();
      if (!v.text) { toast('作業名を入れてください'); text.focus(); return; }
      if (!v.every_hour && !v.time) { toast('時刻を入れてください'); time.focus(); return; }
      save.disabled = true;
      try {
        const wasNew = !r.id;
        if (r.id) await S.api(`office_routines?id=eq.${r.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(v) });
        else { const got = await S.api('office_routines?select=id', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(v) }); r.id = got && got[0] && got[0].id; }
        Object.assign(r, v); if (wasNew && r.id) routines.push(r);
        toast(wasNew ? '追加しました' : '保存しました');
        row.classList.remove('dirty', 'new'); save.textContent = '保存'; save.disabled = true;
        del.setAttribute('aria-label', `「${r.text}」を削除`);
        flushReload();
      } catch (e) { toast(errText(e)); save.disabled = false; }
    };
    del.onclick = async () => {
      if (!r.id) { row.remove(); flushReload(); return; }
      if (!confirm(`「${r.text}」を削除しますか？（元に戻せません）`)) return;
      try { await S.api(`office_routines?id=eq.${r.id}`, { method: 'DELETE' }); toast('削除しました'); routines = routines.filter(x => x !== r); row.remove(); flushReload(); }
      catch (e) { toast(errText(e)); }
    };
    return row;
  }

  // 直している途中の行があるときは、ほかからの変更で画面を作り直さない（あとでまとめて読み直す）
  function flushReload() {
    if (!pendingReload || anyDirty()) return;
    pendingReload = false; loadChars(); loadRoutines();
  }
  const onRemote = () => { if (!can()) return; pendingReload = true; if (!anyDirty()) flushReload(); };

  renderAuth();
  gate();
  S.subscribe('office_characters', onRemote);
  S.subscribe('office_routines', onRemote);
  window.addEventListener('beforeunload', ev => { if (anyDirty()) { ev.preventDefault(); ev.returnValue = ''; } });
})();
