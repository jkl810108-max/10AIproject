// 「操作紀錄」分頁（p20，2026-12-14 依使用者要求）：上方按類別切換，第二排按種類切換（一次一張表，不混在一起），可取消、可還原的項目沿用原本畫面的功能與按鈕（2026-12-14 由各頁併入）。
(function () {
  const page = $('#p20');
  const bar = el('div', { className: 'bar subtabs', style: 'margin:8px 0 14px' });
  const body = el('div');
  page.append(el('h1', { textContent: '操作紀錄' }), bar, body);
  let cur = 'review';
  const sub = {}; // 類別 id → 目前看的是第幾張表

  const tableOf = (t) => el('section', {}, 
    t.rows.length
      ? window.fit8(el('div', { className: 'wrap' }, window.fxTable(t.widths,
        el('thead', {}, el('tr', {}, ...t.columns.map((c) => el('th', { textContent: c })))),
        el('tbody', {}, ...t.rows.map((r) => el('tr', {}, ...r.map((v) => el('td', {}, el('div', { className: 'clamp3', textContent: v, title: v })))))))))
      : el('p', { className: 'dim', textContent: '目前沒有紀錄' }));

  // 可操作的清單：直接用原本各頁的畫面與功能。replace＝取代同類別的唯讀表；否則加在最前面
  const LIVE = {
    fix: { title: '已做的判定（可取消）', draw: (box) => window.renderDecisions(box) },
    transfer: { title: '應徵紀錄（可取消）', draw: (box) => window.renderTransfers(box) },
    rules: { title: '修改紀錄', replace: true, draw: (box) => window.showRulesHistory(box) },
    policy: { title: '修改紀錄', replace: true, draw: (box) => window.showPolicyHistory(box) },
  };
  window.reloadRecords = () => { if (!page.hidden) load(); };

  async function load() {
    let cats;
    try { cats = (await (await fetch('/api/records')).json()).categories; }
    catch (e) { body.replaceChildren(el('p', { className: 'msg err', textContent: '紀錄讀取失敗：' + e })); return; }
    const views = cats.map((c) => {
      const live = LIVE[c.id];
      const tables = c.tables.map((t) => ({ label: t.title + '（' + t.rows.length + '）', node: () => tableOf(t) }));
      if (live) {
        const box = el('section', {}, el('p', { className: 'dim', textContent: '讀取中…' }));
        const item = { label: live.replace ? live.title + '（' + c.tables.reduce((n, t) => n + t.rows.length, 0) + '）' : live.title, node: () => { live.draw(box); return box; } };
        if (live.replace) tables.splice(0, tables.length, item); else tables.unshift(item);
      }
      const sections = tables.map((t) => t.node());
      const picks = tables.map((t, i) => el('button', { type: 'button', textContent: t.label, onclick: () => pick(i) }));
      const pick = (i) => {
        sub[c.id] = i;
        sections.forEach((x, k) => { x.hidden = k !== i; picks[k].classList.toggle('primary', k === i); picks[k].setAttribute('aria-pressed', String(k === i)); });
      };
      pick(sub[c.id] || 0);
      return el('div', {}, el('div', { className: 'bar subpills' }, ...picks), ...sections);
    });
    const buttons = cats.map((c) => el('button', { type: 'button', textContent: c.name + '（' + c.tables.reduce((n, t) => n + t.rows.length, 0) + '）', onclick: () => show(c.id) }));
    const show = (id) => {
      cur = id;
      cats.forEach((c, i) => { const on = c.id === id; views[i].hidden = !on; buttons[i].classList.toggle('primary', on); buttons[i].setAttribute('aria-pressed', String(on)); });
    };
    bar.replaceChildren(...buttons);
    body.replaceChildren(...views);
    show(cur);
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p20 = load;
})();
