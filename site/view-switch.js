/* 2D と 3D の切り替え
   - はじめは 2D。3D を押した人だけ、3D の部品（Three.js と office3d.js）を読み込む
   - 選んだ表示はこの端末に覚えておく。URL に ?view=3d を付けても 3D で開く
   - 3D が使えない端末では、メッセージを出して 2D に戻す */
(() => {
  const kit = window.__officeKit;
  if (!kit || !kit.world) return;
  const KEY = 'office.view.v1';
  const $ = id => document.getElementById(id);
  const wrap = document.querySelector('.view-wrap');
  const host = $('stage3d'), stage = $('stage'), scroll = $('stageScroll'), hint = $('scrollHint'), toast = $('toast');
  const buttons = [...document.querySelectorAll('.viewswitch button')];
  let view3d = null, loading = null, cur = '2d';

  function mark(v) { buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === v))); wrap.dataset.view = v; }
  function fail(msg) {
    const m = $('o3msg'); m.textContent = msg; m.hidden = false;
    setTimeout(() => { m.hidden = true; }, 6000);
  }
  async function setView(v) {
    if (v === cur && (v === '2d' || view3d)) return;
    if (v === '3d') {
      mark('3d');
      host.hidden = false; scroll.hidden = true; hint.dataset.off = '1';
      host.appendChild(toast);
      try {
        if (!view3d) {
          host.classList.add('loading');
          loading = loading || import('./office3d.js');
          const mod = await loading;
          view3d = mod.mount(kit, host);
          $('o3home').onclick = () => view3d.home();
          kit.view3d = view3d; // 説明カードの「追いかける」から使う
        }
        host.classList.remove('loading');
        kit.setView3d(true); view3d.show(); cur = '3d';
        save('3d');
      } catch (e) {
        console.warn('3D表示を開けませんでした', e);
        loading = null; host.classList.remove('loading');
        cur = '3d'; setView('2d');
        fail('この端末では3D表示を開けませんでした。2Dで表示しています');
      }
      return;
    }
    if (view3d) view3d.hide();
    kit.setView3d(false); cur = '2d';
    host.hidden = true; scroll.hidden = false; delete hint.dataset.off;
    stage.appendChild(toast);
    mark('2d'); save('2d');
  }
  function save(v) { try { localStorage.setItem(KEY, v); } catch (_) {} }
  buttons.forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
  const q = new URLSearchParams(location.search).get('view');
  let first = q === '3d' || q === '2d' ? q : null;
  if (!first) { try { first = localStorage.getItem(KEY); } catch (_) {} }
  mark('2d');
  if (first === '3d') setView('3d');
  if (new URLSearchParams(location.search).has('debug')) window.__view3d = () => view3d;
})();
