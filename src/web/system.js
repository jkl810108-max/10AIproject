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
    el('div', { className: 'bar' }, el('label', {}, '基準日 ', asOf), todayBtn, saveBtn), asOfLog);

  // 備份還原
  const list = el('div', {});
  const restoreLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  const restoreCard = el('div', { className: 'syscard' }, el('h2', { textContent: '從備份還原' }),
    list, restoreLog);

  // 規則設定（第 5 題 a）：超過保存期限的人（只提醒，系統不會自己刪）
  const retBox = el('div', {});
  const retCard = el('div', { className: 'syscard', hidden: true }, el('h2', { textContent: '超過保存期限的應徵者' }), retBox);

  // AI 輔助（2026-12-14 依使用者要求）：是否使用 AI（預設不使用）、之後串接的位址與模型、各功能開關。
  // 不使用時所有 AI 按鈕都不顯示，系統照原本運作；AI 只給建議，要人確認才使用。
  const aiOn = el('input', { type: 'checkbox', id: 'aion' });
  const aiState = el('span', { className: 'dim' });
  const aiEp = el('input', { id: 'aiep', placeholder: '尚未串接（之後填 AI 服務的網址）', style: 'min-width:320px' });
  const aiModel = el('input', { id: 'aimodel', placeholder: '模型名稱（可留空）', style: 'width:200px' });
  const aiTime = el('input', { id: 'aitime', type: 'number', min: 1, max: 600, step: 1, style: 'width:80px' });
  const aiFeat = el('div', { className: 'aifeat' });
  const aiLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  const aiSave = el('button', { type: 'button', className: 'primary', textContent: '儲存 AI 設定' });
  let aiTasks = [];
  const drawAi = (s) => {
    aiTasks = s.tasks || [];
    aiOn.checked = !!s.enabled; aiEp.value = s.endpoint || ''; aiModel.value = s.model || ''; aiTime.value = Math.round((s.timeoutMs || 60000) / 1000);
    aiState.textContent = '目前：' + (s.enabled ? '使用 AI 輔助' : '不使用') + '｜' + (s.connected ? 'AI 已串接' : 'AI 尚未串接（按 AI 按鈕會顯示「AI 尚未串接」）');
    aiFeat.replaceChildren(...aiTasks.map((t) => el('label', { style: 'display:block;margin:3px 0' }, el('input', { type: 'checkbox', checked: s.features[t.id] !== false, value: t.id }), ' ' + t.label, el('span', { className: 'dim', textContent: '　（' + t.where + '）' }))));
  };
  const loadAi = async () => { try { drawAi(await (await fetch('/api/ai')).json()); } catch (e) { /* 讀不到就維持原樣 */ } };
  aiSave.onclick = async () => {
    const features = {};
    aiFeat.querySelectorAll('input[type=checkbox]').forEach((c) => { features[c.value] = c.checked; });
    aiSave.disabled = true;
    try {
      const j = await (await fetch('/api/ai-config', { method: 'POST', headers: H, body: JSON.stringify({ enabled: aiOn.checked, endpoint: aiEp.value, model: aiModel.value, timeoutMs: Number(aiTime.value || 60) * 1000, features }) })).json();
      say(aiLog, j.ok ? { ok: true, message: 'AI 設定已儲存：' + (aiOn.checked ? '使用 AI 輔助，各頁會出現「✦」開頭的 AI 按鈕。' : '不使用 AI，AI 按鈕都已隱藏。') } : j);
      if (j.ok) { drawAi(j.status); if (window.loadAiStatus) await window.loadAiStatus(); }
    } catch (e) { say(aiLog, { ok: false, message: String(e) }); }
    aiSave.disabled = false;
  };
  const aiCard = el('div', { className: 'syscard', id: 'aicard' }, el('h2', { textContent: 'AI 輔助' }),
    el('div', { className: 'bar' }, el('label', {}, aiOn, ' 使用 AI 輔助'), aiState),
    el('div', { className: 'bar', style: 'margin-top:6px' }, el('label', {}, 'AI 位址 ', aiEp), el('label', {}, '模型 ', aiModel), el('label', {}, '等候上限 ', aiTime, ' 秒')),
    el('details', { className: 'sfold', open: false }, el('summary', { textContent: '各項 AI 功能（可個別關閉）' }), aiFeat),
    el('div', { className: 'bar', style: 'margin-top:8px' }, aiSave), aiLog);
  loadAi();

  // 寄件網域（2026-12-14）：逐筆新增，起始為空；真實網域由專員填寫，系統不預填
  const sndBox = el('div', {});
  const sndEmpty = el('p', { className: 'dim', textContent: '目前沒有新增的網域。' });
  const sndLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  let sndLabels = {};
  let sndRows = [];
  const drawSenders = () => { sndEmpty.hidden = !!sndRows.length; sndBox.replaceChildren(...sndRows.map((r) => r.node)); };
  const addSender = (kind, domain) => {
    const sel = el('select', { ariaLabel: '寄件網域類型' }, ...Object.entries(sndLabels).map(([k, t]) => new Option(t, k)));
    sel.value = kind;
    const inp = el('input', { value: domain, ariaLabel: '寄件網域', placeholder: '例如 mail.company.com.tw', style: 'flex:1;min-width:200px' });
    const row = { sel, inp };
    const del = el('button', { type: 'button', textContent: '刪除', onclick: () => { sndRows = sndRows.filter((r) => r !== row); drawSenders(); } });
    row.node = el('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:6px 0' }, inp, sel, del);
    sndRows.push(row);
    drawSenders();
    return inp;
  };
  const sndAdd = el('button', { type: 'button', textContent: '＋ 新增網域', onclick: () => addSender('A', '').focus() });
  const sndSave = el('button', { type: 'button', className: 'primary', textContent: '儲存寄件網域' });
  const sndCard = el('div', { className: 'syscard', id: 'sendercard' }, el('h2', { textContent: '寄件網域' }), sndEmpty, sndBox, el('div', { className: 'bar', style: 'margin-top:8px' }, sndAdd, sndSave), sndLog);
  const loadSenders = async () => {
    try {
      const j = await (await fetch('/api/senders')).json();
      sndLabels = j.labels;
      sndRows = [];
      Object.keys(j.labels).forEach((k) => (j.senders[k] || []).forEach((d) => addSender(k, d)));
      drawSenders();
    } catch (e) { /* 讀不到就維持原樣 */ }
  };
  sndSave.onclick = async () => {
    sndSave.disabled = true;
    try {
      const body = {};
      sndRows.forEach((r) => { (body[r.sel.value] = body[r.sel.value] || []).push(r.inp.value); });
      const j = await (await fetch('/api/senders', { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
      say(sndLog, j.ok ? j : { ok: false, message: j.error });
      if (j.ok) { await loadSenders(); if (window.refreshAfterRules) window.refreshAfterRules(); }
    } catch (e) { say(sndLog, { ok: false, message: String(e) }); }
    sndSave.disabled = false;
  };
  loadSenders();

  // 放在「刪除全部資料」之前
  const danger = page.querySelector('.dz');
  const before = danger ? danger.closest('.syscard') : null;
  page.insertBefore(sndCard, before);
  page.insertBefore(aiCard, before);
  page.insertBefore(retCard, before);
  page.insertBefore(asOfCard, before);
  page.insertBefore(restoreCard, before);

  window.sysExtra = function (j) {
    today = j.today || '';
    const ret = j.retention || { months: 0, list: [] };
    retCard.hidden = !ret.months;
    if (ret.months) retBox.replaceChildren(
      el('p', { className: 'msg', textContent: '保存期限 ' + ret.months + ' 個月（以基準日計算）' }),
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
// 只綁系統頁自己的按鈕：其他分頁也用 .clr 樣式（例如評分設定的「刪除」），不可被接成刪除全部資料
document.querySelectorAll('#p9 .clr').forEach(b=>b.onclick=async()=>{
const c=prompt('將刪除全部資料：候選人、投遞、經歷、專員的勾選／理由／備註、重複判定、欄位修正紀錄，以及專案內複製的信件副本（你電腦上的原始信件不受影響；搜尋條件與評分設定保留）。\n刪除前會自動備份資料庫。\n確定請輸入：del');
if(c!=='del'){logIt({ok:false,message:'已取消，沒有刪除任何資料。'},'#syslog');return}
busy(true);try{const r=await fetch('/api/clear',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({confirm:c})});logIt(await r.json(),'#syslog')}catch(e){logIt({ok:false,message:String(e)},'#syslog')}
busy(false);await window.refreshAfterRules()});
})();
