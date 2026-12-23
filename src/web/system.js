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
    if (!await ask('把基準日（「今天」）改為 ' + asOf.value + '？\n年資（在職至今）、逾期天數、可到職日旗標都會重新計算；您的覆核決定不受影響。')) return;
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

  // AI 輔助（2026-12-14 依使用者要求）：是否使用 AI（預設不使用）、連線與模型、各功能開關。
  // 不使用時所有 AI 按鈕都不顯示，系統照原本運作；AI 只給建議，要人確認才使用。
  const providers = { off: '無 AI', local: '本地模型', gemini: 'Gemini' };
  let selected = 'off', saved, revision = 0;
  const providerOf = model => model?.startsWith('gemini/') ? 'gemini' : 'local';
  const choices = Object.entries(providers).map(([value, label]) => {
    const radio = el('input', { type: 'radio', name: 'ai-provider', value, disabled: true });
    radio.onchange = () => { if (radio.checked) selectProvider(value); };
    return el('label', {}, radio, ' ' + label);
  });
  const aiState = el('span', { className: 'dim' });
  const aiHost = el('input', { id: 'aihost', autocomplete: 'off', spellcheck: false, placeholder: '主機 IP 或 https://….trycloudflare.com', style: 'width:390px;max-width:100%' });
  const aiPort = el('input', { id: 'aiport', type: 'number', min: 1024, max: 65535, step: 1, style: 'width:100px' });
  const aiModel = el('select', { id: 'aimodel', style: 'min-width:220px' });
  const aiLoad = el('button', { type: 'button', textContent: '載入模型' });
  const ipField = el('label', {}, '位址 ', aiHost);
  const portField = el('label', {}, '連接埠 ', aiPort);
  const pairCode = el('input', { type: 'password', autocomplete: 'off', placeholder: '首次配對請貼上完整配對碼', style: 'width:250px;max-width:100%' });
  const pairBtn = el('button', { type: 'button', textContent: '配對主機' });
  const pairRow = el('div', { className: 'bar', style: 'margin-top:6px' }, el('label', {}, '裝置配對碼 ', pairCode), pairBtn);
  const showProvider = () => {};
  aiModel.onchange = showProvider;
  let demoAccess;
  const demoName = () => /^https:\/\/([a-z0-9-]+\.trycloudflare\.com)\/?$/i.exec(aiHost.value.trim())?.[1].toLowerCase();
  const target = () => ({ center: true, host: demoName() || aiHost.value.trim(), port: demoName() ? 11435 : Number(aiPort.value) });
  pairBtn.onclick = async () => {
    const code = pairCode.value.trim();
    if (!/^[a-f0-9]{64}\.[\w-]{43}$/.test(code)) return say(aiLog, { ok: false, message: '請貼上主機 [6] 產生的完整配對碼。' });
    if (!await ask('請和主機畫面核對 SHA-256 指紋，完全相同才按確定。\n' + code.slice(0,64))) return;
    pairBtn.disabled = true;
    try {
      const response = await fetch('/api/ai-pair', { method: 'POST', headers: H, body: JSON.stringify({ ...target(), code }) });
      say(aiLog, await response.json());
    } catch { say(aiLog, {ok:false,message:'配對失敗，請檢查主機。'}); }
    finally { pairCode.value = ''; pairBtn.disabled = false; }
  };
  const resetConnection = () => {
    revision++; pairCode.value = ''; aiLog.hidden = true;
    portField.style.display = demoName() ? 'none' : '';
    pairRow.style.display = demoName() || aiHost.value.trim() === '127.0.0.1' ? 'none' : 'flex';
    setModels([], '');
  };
  aiHost.oninput = () => {
    const [url, code] = aiHost.value.trim().split('#');
    aiHost.value = url;
    const host = demoName();
    demoAccess = host && /^[\w-]{43}$/.test(code || '') ? { host, code } : undefined;
    resetConnection();
    if (host && code !== undefined) say(aiLog, demoAccess
      ? {ok:true,message:'已讀取 DEMO 連結，授權資訊已隱藏。請載入模型。'}
      : {ok:false,message:'連結不完整，請複製主機 [8] 顯示的整行連結。'});
  };
  aiPort.oninput = resetConnection;
  const setModels = (names, cur) => {
    aiModel.replaceChildren(new Option('（請選擇模型）', ''), ...Array.from(new Set([...(cur ? [cur] : []), ...names])).map((m) => new Option(m, m)));
    aiModel.value = cur || ''; showProvider();
  };
  const aiTime = el('input', { id: 'aitime', type: 'number', min: 1, max: 600, step: 1, style: 'width:80px' });
  const aiLog = el('div', { className: 'log', style: 'margin-top:8px', hidden: true });
  const aiSave = el('button', { type: 'button', className: 'primary', textContent: '儲存設定' });
  const selectProvider = value => {
    selected = value;
    aiModel.disabled = value === 'gemini';
    const off = value === 'off';
    aiSettings.style.display = off ? 'none' : '';
    (off ? saveHome : featSlot).append(aiSave); // 無 AI 時整張設定收起，儲存鈕改放卡片底部
    resetConnection();
    const sameTarget = target().host === saved.host && target().port === saved.port;
    if (!off && sameTarget && providerOf(saved.model) === value) setModels([], saved.model);
    for (const label of choices) {
      label.firstChild.checked = label.firstChild.value === value;
      label.firstChild.disabled = false;
    }
  };
  const drawAi = (s) => {
    saved = s;
    demoAccess = undefined;
    aiHost.value = s.host?.endsWith('.trycloudflare.com') ? 'https://' + s.host : s.host || '127.0.0.1'; aiPort.value = s.port;
    aiTime.value = Math.round((s.timeoutMs || 60000) / 1000);
    selected = 'off';
    selectProvider(s.enabled ? providerOf(s.model) : 'off');
    aiState.textContent = '已儲存：' + providers[selected] + (s.enabled && s.model ? '｜' + s.model : '');
    aiSave.disabled = false;
  };
  const loadAi = async () => { try { drawAi(await (await fetch('/api/ai')).json()); } catch { say(aiLog, {ok:false,message:'無法讀取 AI 設定，請重新整理。'}); } };
  // 用畫面上目前填的主機位址試連，還沒儲存也可以先載入
  aiLoad.onclick = async () => {
    const current = revision;
    aiLoad.disabled = true; aiLoad.textContent = '連線中…';
    try {
      if (demoAccess && demoAccess.host === demoName()) {
        const auth = await (await fetch('/api/ai-pair', { method: 'POST', headers: H, body: JSON.stringify({ ...target(), code: demoAccess.code }) })).json();
        if (current !== revision) return;
        if (!auth.ok) return say(aiLog, auth);
        demoAccess = undefined;
      }
      const j = await (await fetch('/api/ai-models', { method: 'POST', headers: H, body: JSON.stringify(target()) })).json();
      if (current !== revision) return;
      if (!j.ok) return say(aiLog, j);
      const names = j.models.filter(name => providerOf(name) === selected);
      setModels(names, selected === 'gemini' ? names[0] : names.includes(aiModel.value) ? aiModel.value : '');
      const empty = selected === 'gemini' ? '找不到 gemini-3.1-flash-lite，請確認主機已啟用 Gemini，且金鑰有效。' : '找不到本地模型，請確認主機已連接 GPUtw 並安裝模型。';
      say(aiLog, { ok: !!names.length, message: names.length && selected === 'gemini' ? '已自動選擇 gemini-3.1-flash-lite，請儲存設定。' : names.length ? '已載入 ' + names.length + ' 個模型，請選擇後儲存。' : empty });
    } catch (e) { if (current === revision) say(aiLog, { ok: false, message: String(e) }); }
    finally { aiLoad.disabled = false; aiLoad.textContent = '載入模型'; }
  };
  aiSave.onclick = async () => {
    if (selected !== 'off' && (!aiModel.value || providerOf(aiModel.value) !== selected)) { say(aiLog, { ok: false, message: '使用 AI 輔助前，請先載入模型並選擇模型。' }); return; }
    aiSave.disabled = true;
    try {
      const j = await (await fetch('/api/ai-config', { method: 'POST', headers: H, body: JSON.stringify(selected === 'off' ? { ...saved, enabled: false } : { enabled: true, ...target(), model: aiModel.value, timeoutMs: Number(aiTime.value || 60) * 1000 }) })).json();
      if (j.ok) { drawAi(j.status); if (window.loadAiStatus) await window.loadAiStatus(); }
      say(aiLog, j.ok ? { ok: true, message: '已儲存：' + providers[selected] } : j);
    } catch (e) { say(aiLog, { ok: false, message: String(e) }); }
    aiSave.disabled = false;
  };
  const featSlot = el('div', { style: 'margin-left:auto' }); // 儲存設定放在「模型／等候上限」那一列的右側
  const saveHome = el('div', { className: 'bar', style: 'margin-top:8px' });
  const aiSettings = el('div', { style: 'display:none' },
    el('div', { className: 'bar', style: 'margin-top:6px' }, el('strong', { textContent: '主機連線' }), ipField, portField, aiLoad),

    pairRow,
    el('div', { className: 'bar', style: 'margin-top:6px' }, el('label', {}, '模型 ', aiModel), el('label', {}, '等候上限 ', aiTime, ' 秒'), featSlot));
  aiSave.disabled = true;
  saveHome.append(aiSave);
  const aiCard = el('div', { className: 'syscard', id: 'aicard' }, el('h2', { textContent: 'AI 輔助' }),
    el('div', { className: 'bar', role: 'radiogroup', ariaLabel: 'AI 模式' }, ...choices, aiState), aiSettings,
    saveHome, aiLog);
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

  // 登入帳號（2026-12-16 依使用者要求）：修改帳號名稱與密碼，要先輸入目前的密碼；改完其他開著的視窗要重新登入
  const pin = (ph, type, ac) => el('input', { type: type || 'password', placeholder: ph, autocomplete: ac || 'new-password', style: 'width:220px' });
  const acOld = pin('目前的密碼', 'password', 'current-password'), acUser = pin('帳號', 'text', 'username'), acNew = pin('新密碼（至少 8 個字）');
  const acMsg = el('span', { className: 'msg' });
  const acSave = el('button', { type: 'button', className: 'primary', textContent: '儲存', onclick: async () => {
    acSave.disabled = true; acMsg.className = 'msg'; acMsg.textContent = '';
    let j;
    try { j = await (await fetch('/api/password-change', { method: 'POST', headers: H, body: JSON.stringify({ oldPassword: acOld.value, user: acUser.value, password: acNew.value }) })).json(); } catch (e) { j = { ok: false, error: '儲存失敗：' + e }; }
    acSave.disabled = false;
    acMsg.className = 'msg ' + (j.ok ? 'ok' : 'err'); acMsg.textContent = j.ok ? j.message : j.error;
    if (j.ok) { acOld.value = acNew.value = ''; if (window.initAuthBar) window.initAuthBar(); }
  } });
  // 登入開關（2026-12-16）：關閉＝打開系統不用輸入帳密，帳號密碼保留；之後勾回來就恢復
  const acOn = el('input', { type: 'checkbox' });
  const acOnMsg = el('span', { className: 'msg' });
  acOn.onchange = async () => {
    acOn.disabled = true; acOnMsg.className = 'msg'; acOnMsg.textContent = '';
    let j;
    try { j = await (await fetch('/api/auth-toggle', { method: 'POST', headers: H, body: JSON.stringify({ on: acOn.checked }) })).json(); } catch (e) { j = { ok: false, error: '儲存失敗：' + e }; }
    acOn.disabled = false;
    if (!j.ok) acOn.checked = !acOn.checked;
    acOnMsg.className = 'msg ' + (j.ok ? 'ok' : 'err');
    acOnMsg.textContent = j.ok ? (acOn.checked ? '已打開登入：之後打開系統要輸入帳號密碼' : '已關閉登入：打開系統不用輸入帳號密碼（帳號密碼保留）') : j.error;
    if (window.initAuthBar) window.initAuthBar();
  };
  const acCard = el('div', { className: 'syscard', id: 'authcard', hidden: true }, el('h2', { textContent: '登入帳號' }),
    el('div', { className: 'bar' }, el('label', {}, acOn, ' 打開系統時要先登入'), acOnMsg),
    el('div', { className: 'bar' }, el('label', {}, '目前的密碼 ', acOld)),
    el('div', { className: 'bar' }, el('label', {}, '帳號 ', acUser), el('label', {}, '新密碼 ', acNew)),
    el('div', { className: 'bar' }, acSave, acMsg));
  fetch('/api/auth-state').then((r) => r.json()).then((j) => { if (j.account) { acCard.hidden = false; acUser.value = j.account; acOn.checked = !j.off; } }).catch(() => {});

  // 放在「刪除全部資料」之前
  const danger = page.querySelector('.dz');
  const before = danger ? danger.closest('.syscard') : null;
  page.insertBefore(acCard, before);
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
      const c = await askText('要從「' + b.file + '」還原嗎？目前的資料會先另存一份備份，再換成這份備份的內容。\n確定請輸入：restore');
      if (c !== 'restore') { say(restoreLog, { ok: false, message: '已取消，資料沒有變更。' }); return; }
      try { say(restoreLog, await (await fetch('/api/restore', { method: 'POST', headers: H, body: JSON.stringify({ file: b.file, confirm: c }) })).json()); }
      catch (e) { say(restoreLog, { ok: false, message: String(e) }); }
      if (window.refreshAfterRules) window.refreshAfterRules();
      if (window.pageHooks && window.pageHooks.p9) window.pageHooks.p9();
    };
    const td = (t) => el('td', { textContent: t });
    const row = (b) => el('tr', {}, td(b.file), td(new Date(b.at).toLocaleString('zh-TW', { hour12: false })), td(Math.round(b.size / 1024) + ' KB'),
      el('td', { textContent: b.hasMail ? '有' : '沒有', title: b.hasMail ? '還原時信件副本一起放回' : '舊版備份：還原後重新匯入前，請先重新上傳原始信件' }),
      el('td', {}, el('button', { type: 'button', textContent: '還原這份', onclick: () => restore(b) })));
    const head = el('thead', {}, el('tr', {}, ...['備份檔', '時間', '大小', '信件副本', ''].map((h) => el('th', { textContent: h }))));
    list.replaceChildren(window.fit8(el('div', { className: 'wrap' }, el('table', {}, head, el('tbody', {}, ...bs.map(row))))));
  };
})();

// 資料位置與「刪除全部資料」（2026-12-07 從 server.ts 的 PAGE 移過來）
(function () {
async function loadSys(){const j=await (await fetch('/api/system')).json();$('#syspaths').replaceChildren(...[['資料庫',j.db],['信件副本',j.inbox],['刪除前備份',j.backup],['規則修改紀錄',j.rulesHistory]].flatMap(([k,v])=>[el('dt',{textContent:k}),el('dd',{textContent:v||'—'})]));if(window.sysExtra)window.sysExtra(j)}
window.pageHooks=window.pageHooks||{};window.pageHooks.p9=loadSys;
// 只綁系統頁自己的按鈕：其他分頁也用 .clr 樣式（例如評分設定的「刪除」），不可被接成刪除全部資料
document.querySelectorAll('#p9 .clr').forEach(b=>b.onclick=async()=>{
const c=await askText('將刪除全部資料：候選人、投遞、經歷、專員的勾選／理由／備註、重複判定、欄位修正紀錄，以及專案內複製的信件副本（你電腦上的原始信件不受影響；評分設定保留）。\n刪除前會自動備份資料庫與信件副本，可從備份還原。\n確定請輸入：del');
if(c!=='del'){logIt({ok:false,message:'已取消，沒有刪除任何資料。'},'#syslog');return}
busy(true);try{const r=await fetch('/api/clear',{method:'POST',headers:{...H,'Content-Type':'application/json'},body:JSON.stringify({confirm:c})});logIt(await r.json(),'#syslog')}catch(e){logIt({ok:false,message:String(e)},'#syslog')}
busy(false);await window.refreshAfterRules()});
})();
