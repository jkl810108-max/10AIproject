// 「進階搜尋」：放在「履歷資料表」頁下方（2026-12-07 依使用者要求合併；容器仍是 #p7）。自訂關鍵字條件、命中依據（欄位＋原文片段）。不計分、不淘汰。（並排比較已移到「履歷覆核」）
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const ST = { pass: '符合', pending: '條件待確認', fail: '未達' };
  const page = $('#p7');
  let meta = null, last = null;

  const cond = el('textarea', { id: 'sq', rows: 5, style: 'width:100%;box-sizing:border-box;font:inherit', placeholder: '每行一個條件；同義詞用「|」或「或」隔開，例如：\nJava\nSpring Boot | Spring\nSQL | MySQL | Oracle' });
  const job = el('select', { id: 'sjob', onchange: () => auto() }, new Option('（不指定職缺）', ''));
  // 「帶入職缺判定條件」：把該職缺的必要條件與加分條件抄進搜尋框（2026-12-07 依使用者要求拿掉「再點一下取消」）
  const fillBtn = el('button', { id: 'sfill', textContent: '帶入職缺判定條件', title: '把該職缺「評分條件設定」裡的必要條件與加分條件抄進下方搜尋框（會取代搜尋框原本的內容）', onclick: () => fill() });
  // 搜尋框改完按「搜尋」才搜（或 Ctrl+Enter）；其他選項一改就自動重搜（2026-12-07 依使用者要求，取代「儲存為該職缺的搜尋條件」）
  const goBtn = el('button', { id: 'sgo', className: 'primary', textContent: '搜尋', title: '用搜尋框目前的條件搜尋（Ctrl+Enter 也可以）', onclick: () => { auto(); msg.textContent = ''; } });
  const mode = el('select', { onchange: () => auto() }, new Option('全部條件都要命中', 'all'), new Option('命中任一條件', 'any'));
  const yrs = el('input', { type: 'number', min: 0, step: 0.5, style: 'width:64px', oninput: () => auto(500) });
  const unk = el('input', { type: 'checkbox', onchange: () => auto() });
  const ch = el('select', { onchange: () => auto() }, new Option('全部管道', ''));
  // 居住縣市（2026-12-10）：選項來自搜尋結果的 countyOptions（全部履歷）
  const county = el('select', { onchange: () => auto() }, new Option('全部', ''));
  function fillCounty(list) { const v = county.value; county.replaceChildren(new Option('全部', ''), ...list.map((c) => new Option(c, c))); county.value = list.includes(v) ? v : ''; }
  const sort = el('select', { onchange: () => auto() }, new Option('投遞時間（先到先看）', 'received'), new Option('命中條件數', 'hits'), new Option('正職年資', 'tenure'), new Option('姓名', 'name'));
  const showAll = el('input', { type: 'checkbox', onchange: () => auto() });
  const scopeBox = el('details', {}, el('summary', { textContent: '搜尋範圍（預設不含自我推薦、連結）' }));
  const msg = el('span', { className: 'msg' });
  scopeBox.addEventListener('change', () => auto()); // 搜尋範圍勾選框是之後才加進來的，用事件委派
  cond.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); auto(); } });
  // 其他選項一改就自動重新搜尋；搜尋框要按「搜尋」
  let timer = null, seq = 0;
  function auto(ms = 0) { clearTimeout(timer); timer = setTimeout(run, ms); }
  const out = el('div');

  page.append(el('h2', { textContent: '進階搜尋（關鍵字搜尋，多個條件、看命中原文）' }),
    el('p', { className: 'msg', textContent: '不產生分數，也不淘汰任何人；只告訴您每個條件命中了哪個詞、在哪個欄位、原文是什麼。英文要完整單字相符（Java 不會命中 JavaScript）；全形半形、大小寫視為相同。' }),
    el('div', { className: 'filters' },
      el('div', { className: 'bar' }, el('label', {}, '職缺 ', job), fillBtn, el('label', {}, '', mode), el('label', {}, '管道 ', ch), el('label', {}, '居住縣市 ', county)),
      el('div', { className: 'bar' }, el('label', {}, '正職年資至少 ', yrs, ' 年'), el('label', {}, unk, ' 含年資不明者'), el('label', {}, '排序 ', sort), el('label', {}, showAll, ' 顯示全部履歷（看每個人命中哪些）')),
      cond, scopeBox,
      el('div', { className: 'bar' }, el('span', { className: 'dim', textContent: '職缺、管道、居住縣市、年資、排序、搜尋範圍一改就會自動重新搜尋。' }), msg, goBtn, el('span', { className: 'dim', textContent: '改完搜尋框按「搜尋」（或 Ctrl+Enter）' }))), out);

  let initP = null;
  const init = () => initP || (initP = doInit()); // 只初始化一次（同時被呼叫也不會重複加選項）
  async function doInit() {
    meta = await (await fetch('/api/search-presets')).json();
    meta.jobs.forEach((j) => job.add(new Option(j.title, j.code)));
    const sc = el('div', {});
    meta.scopes.forEach(([k, label]) => sc.append(el('label', { style: 'margin-right:12px;white-space:nowrap' }, el('input', { type: 'checkbox', value: k, checked: meta.defaultScopes.includes(k) }), ' ' + label)));
    scopeBox.append(sc);
    const r = await (await fetch('/api/resumes')).json();
    [...new Set((Array.isArray(r) ? r : []).flatMap((x) => x.channels))].sort().forEach((c) => ch.add(new Option(c, c)));
    // 居住縣市選單：先用一次不帶條件的搜尋取得全部縣市
    try { fillCounty((await (await fetch('/api/search', { method: 'POST', headers: H, body: JSON.stringify({ conditions: '' }) })).json()).countyOptions || []); } catch (e) { /* 失敗時搜尋後再補 */ }
  }
  // 「評分條件設定」新增職缺或改名後，重新載入職缺選單（保留目前選的值）
  async function refreshJobs() {
    if (!initP) return;
    await initP;
    const m = await (await fetch('/api/search-presets')).json();
    meta.presets = m.presets; meta.jobs = m.jobs;
    const v = job.value;
    job.replaceChildren(new Option('（不指定職缺）', ''));
    m.jobs.forEach((j) => job.add(new Option(j.title, j.code)));
    job.value = m.jobs.some((j) => j.code === v) ? v : '';
  }
  window.refreshSearchJobs = refreshJobs;

  const scopes = () => [...scopeBox.querySelectorAll('input:checked')].map((i) => i.value);
  async function fill() {
    if (!job.value) { msg.textContent = '請先選職缺'; msg.className = 'msg err'; return; }
    cond.value = (await (await fetch('/api/search-fill?job=' + job.value)).json()).conditions;
    msg.textContent = '已帶入該職缺的必要條件與加分條件，已重新搜尋'; msg.className = 'msg ok'; auto();
  }

  async function run() {
    await init();
    const body = { conditions: cond.value, mode: mode.value, scopes: scopes(), minYears: window.checkYears(yrs), includeUnknown: unk.checked, channel: ch.value, county: county.value, job: job.value, sort: sort.value, showAll: showAll.checked };
    const my = ++seq;
    const res = await (await fetch('/api/search', { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
    if (my !== seq) return; // 已經有更新的搜尋送出，丟掉這次較舊的結果
    last = res;
    render();
  }

  function hitCell(c) {
    const box = el('div', { style: 'margin-bottom:4px' }, el('b', { textContent: (c.matched ? '✔ ' : '✘ ') + c.alts.join(' 或 '), style: `color:${c.matched ? '#1b7a2b' : '#b00020'}` }));
    for (const h of c.hits) { const d = el('div', { className: 'ev' }); d.innerHTML = '<small class="dim">' + h.field.replace(/[<>&]/g, '') + '（' + h.kw.join('、').replace(/[<>&]/g, '') + '）</small> ' + h.snippet; box.append(d); }
    return box;
  }

  function render() {
    out.replaceChildren();
    if (!last) return;
    out.append(el('h2', { textContent: `結果：${last.shown} / 共 ${last.total} 位` }));
    const tb = el('tbody');
    for (const r of last.rows) {
      tb.append(el('tr', {}, el('td', { textContent: r.name + (r.passes ? '' : '（未全中）') }), el('td', { textContent: r.jobs.map((c) => window.jobName(c)).join('、') }), el('td', { textContent: r.channels.join('、') }),
        el('td', { textContent: r.firstReceivedAt.slice(5, 16).replace('T', ' ') }), el('td', { textContent: r.fulltime }), el('td', { textContent: r.judge.map((j) => window.jobName(j.job) + ' ' + (ST[j.status] || j.status)).join('、') }),
        el('td', { textContent: last.conditions.length ? r.matchedCount + '/' + last.conditions.length : '—' }), el('td', {}, ...(r.conditions.length ? r.conditions.map(hitCell) : [el('span', { className: 'dim', textContent: '（沒有設定條件）' })])),
        el('td', {}, el('div', { className: 'dim', textContent: (r.counties || []).join('、') }), el('button', { type: 'button', textContent: '轉介…', title: '人才庫轉介：詢問意願草稿、建立其他職缺的應徵紀錄', onclick: () => window.openTransfer({ key: r.key, name: r.name, job: '', applied: r.jobs }) }))));
    }
    fillCounty(last.countyOptions || []);
    if (!last.rows.length) tb.append(el('tr', {}, el('td', { colSpan: 9, textContent: '沒有符合的人。可以改成「命中任一條件」，或勾「顯示全部履歷」看每個人命中哪些。' })));
    out.append(el('div', { className: 'wrap' }, window.fxTable([10, 9, 8, 8, 8, 10, 5, 33, 9], el('thead', {}, el('tr', {}, ...['姓名', '應徵', '管道', '首次投遞', '正職年資', '判定', '命中', '命中依據（欄位＋原文）', '縣市／轉介'].map((t) => el('th', { textContent: t })))), tb)));
  }

  // 從「履歷資料表」的「進階搜尋 →」或「評分條件設定」的「到進階搜尋試搜」帶過來：搜尋詞、管道、年資
  async function openAdvancedSearch(o) {
    await init();
    job.value = o.job || ''; mode.value = 'all'; showAll.checked = !!o.job;
    cond.value = (o.q || '').trim();
    ch.value = o.ch || ''; county.value = o.county || ''; yrs.value = o.yr || ''; unk.checked = !!o.yu;
    scopeBox.querySelectorAll('input').forEach((i) => { i.checked = meta.defaultScopes.includes(i.value); });
    msg.textContent = o.from === 'rules' ? '已帶入「評分條件設定」這條的關鍵字（顯示全部履歷，看每個人命中哪些）。注意：進階搜尋不套用同義詞表、範圍可自選，結果可能與判定不同；判定以「評分條件設定」的試算為準。' : '已帶入「履歷資料表」的搜尋條件；可再加條件（每行一個），改完按「搜尋」。'; msg.className = 'msg ok';
    await run();
  }

  window.openAdvancedSearch = openAdvancedSearch;
  // 資料在別的分頁改過（合併、修正、轉成履歷、改評分條件）：切回這頁時用同樣的條件重搜一次（#40）
  let stale = false;
  window.markSearchStale = () => { stale = true; };
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p7 = async () => { await init(); if (stale) { stale = false; if (last) await run(); } };
})();
