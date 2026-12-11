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
    try { const j = await (await fetch('/api/as-of', { method: 'POST', headers: H, body: JSON.stringify({ asOf: asOf.value }) })).json(); say(asOfLog, j); if (j.ok && window.resetReportAsOf) window.resetReportAsOf(); }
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

  // 人資規則選項（第 5 題 a）：超過保存期限的人（只提醒，系統不會自己刪）
  const retBox = el('div', {});
  const retCard = el('div', { className: 'syscard', hidden: true }, el('h2', { textContent: '超過保存期限的應徵者' }), retBox);

  // 放在「刪除全部資料」之前
  const danger = page.querySelector('.dz');
  const before = danger ? danger.closest('.syscard') : null;
  page.insertBefore(retCard, before);
  page.insertBefore(asOfCard, before);
  page.insertBefore(restoreCard, before);

  window.sysExtra = function (j) {
    today = j.today || '';
    const ret = j.retention || { months: 0, list: [] };
    retCard.hidden = !ret.months;
    if (ret.months) retBox.replaceChildren(
      el('p', { className: 'msg', textContent: '依「人資規則選項」：沒錄取的人資料保存 ' + ret.months + ' 個月。下面是最後一次投遞超過 ' + ret.months + ' 個月、而且沒被標「進面試」的人（以基準日計算）。系統不會自己刪除，請您確認後處理。' }),
      ret.list.length ? window.fit8(el('div', { className: 'wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['姓名', '應徵職缺', '最後一次投遞'].map((h) => el('th', { textContent: h })))),
        el('tbody', {}, ...ret.list.map((r) => el('tr', {}, el('td', { textContent: r.name }), el('td', { textContent: r.jobs.join('、') }), el('td', { textContent: r.last }))))))) : el('p', { className: 'dim', textContent: '目前沒有超過期限的人。' }));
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
    list.replaceChildren(window.fit8(el('div', { className: 'wrap' }, el('table', {}, head, el('tbody', {}, ...bs.map(row))))));
  };
})();

// 資料位置與「刪除全部資料」（2026-12-07 從 server.ts 的 PAGE 移過來）
(function () {
async function loadSys(){const j=await (await fetch('/api/system')).json();$('#syspaths').replaceChildren(...[['資料庫',j.db],['信件副本',j.inbox],['刪除前備份',j.backup],['規則修改紀錄',j.rulesHistory]].flatMap(([k,v])=>[el('dt',{textContent:k}),el('dd',{textContent:v||'—'})]));if(window.sysExtra)window.sysExtra(j)}
window.pageHooks=window.pageHooks||{};window.pageHooks.p9=loadSys;
// 只綁系統頁自己的按鈕：其他分頁也用 .clr 樣式（例如評分條件設定的「刪除」），不可被接成刪除全部資料
document.querySelectorAll('#p9 .clr').forEach(b=>b.onclick=async()=>{
const c=prompt('將刪除全部資料：候選人、投遞、經歷、專員的勾選／理由／備註、重複判定、欄位修正紀錄，以及專案內複製的信件副本（你電腦上的原始信件不受影響；搜尋條件與評分條件設定保留）。\n刪除前會自動備份資料庫。\n確定請輸入：del');
if(c!=='del'){logIt({ok:false,message:'已取消，沒有刪除任何資料。'},'#syslog');return}
busy(true);try{const r=await fetch('/api/clear',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({confirm:c})});logIt(await r.json(),'#syslog')}catch(e){logIt({ok:false,message:String(e)},'#syslog')}
busy(false);await window.refreshAfterRules()});
})();
