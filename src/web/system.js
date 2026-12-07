// 「系統」分頁的維護功能：基準日（「今天」）設定、從備份還原。
// 基準日預設是題目情境的 2026-10-05；實際使用時可改成今天。年資、逾期、可到職日旗標、週報預設截止日都以它計算。
(function () {
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const page = document.querySelector('#p9');
  if (!page) return;
  const say = (box, r) => { box.hidden = false; box.className = 'log ' + (r.ok ? 'ok' : 'err'); box.textContent = r.message || r.error || ''; };

  // 基準日
  const asOf = el('input', { id: 'sysasof', type: 'date', style: 'width:160px' });
  const todayBtn = el('button', { type: 'button', textContent: '填入今天日期' });
  const saveBtn = el('button', { type: 'button', textContent: '套用基準日' });
  const asOfLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  let today = '';
  todayBtn.onclick = () => { if (today) asOf.value = today; };
  saveBtn.onclick = async () => {
    if (!asOf.value) return;
    if (!confirm('把基準日（「今天」）改為 ' + asOf.value + '？\n年資（在職至今）、逾期天數、可到職日旗標都會重新計算；您的覆核決定不受影響。')) return;
    saveBtn.disabled = true;
    try { say(asOfLog, await (await fetch('/api/as-of', { method: 'POST', headers: H, body: JSON.stringify({ asOf: asOf.value }) })).json()); }
    catch (e) { say(asOfLog, { ok: false, message: String(e) }); }
    saveBtn.disabled = false;
    if (window.refreshAfterRules) window.refreshAfterRules();
  };
  const asOfCard = el('div', { className: 'syscard' }, el('h2', { textContent: '基準日（系統的「今天」）' }),
    el('p', { className: 'msg', textContent: '年資「在職至今」算到這一天所在的月份；逾期天數、可到職日是否超過一個月、週報預設的統計截止日都以這一天計算。題目情境預設為 2026-10-05，實際使用時請改成今天。' }),
    el('div', { className: 'bar' }, el('label', {}, '基準日 ', asOf), todayBtn, saveBtn), asOfLog);

  // 備份還原
  const list = el('div', {});
  const restoreLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  const restoreCard = el('div', { className: 'syscard' }, el('h2', { textContent: '從備份還原' }),
    el('p', { className: 'msg', textContent: '「刪除全部資料」前系統會自動備份。選一個備份還原：還原前會先把目前的資料再備份一次。備份不含信件副本，之後若要重新匯入，請重新上傳原始信件。' }),
    list, restoreLog);

  // 放在「刪除全部資料」之前
  const danger = page.querySelector('.dz');
  const before = danger ? danger.closest('.syscard') : null;
  page.insertBefore(asOfCard, before);
  page.insertBefore(restoreCard, before);

  window.sysExtra = function (j) {
    today = j.today || '';
    if (!asOf.value) asOf.value = j.asOf || '';
    const bs = Array.isArray(j.backups) ? j.backups : [];
    if (!bs.length) { list.replaceChildren(el('p', { className: 'dim', textContent: '目前沒有備份檔。' })); return; }
    const restore = async (b) => {
      const c = prompt('要從「' + b.file + '」還原嗎？目前的資料會先另存一份備份，再換成這份備份的內容。\n確定請輸入：restore');
      if (c !== 'restore') { say(restoreLog, { ok: false, message: '已取消，資料沒有變更。' }); return; }
      try { say(restoreLog, await (await fetch('/api/restore', { method: 'POST', headers: H, body: JSON.stringify({ file: b.file, confirm: c }) })).json()); }
      catch (e) { say(restoreLog, { ok: false, message: String(e) }); }
      if (window.refreshAfterRules) window.refreshAfterRules();
      if (window.pageHooks && window.pageHooks.p9) window.pageHooks.p9();
    };
    const td = (t) => el('td', { textContent: t });
    const row = (b) => el('tr', {}, td(b.file), td(new Date(b.at).toLocaleString('zh-TW', { hour12: false })), td(Math.round(b.size / 1024) + ' KB'),
      el('td', {}, el('button', { type: 'button', textContent: '還原這份', onclick: () => restore(b) })));
    const head = el('thead', {}, el('tr', {}, ...['備份檔', '時間', '大小', ''].map((h) => el('th', { textContent: h }))));
    list.replaceChildren(el('div', { className: 'wrap' }, el('table', {}, head, el('tbody', {}, ...bs.map(row)))));
  };
})();
