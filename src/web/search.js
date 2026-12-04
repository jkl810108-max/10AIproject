// 「進階搜尋」分頁：自訂關鍵字條件、命中依據（欄位＋原文片段）、並排比較 2–4 位。不計分、不淘汰。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const ST = { pass: '符合', pending: '待確認', fail: '未達' };
  const page = $('#p7');
  let meta = null, picked = new Set(), last = null;

  const cond = el('textarea', { id: 'sq', rows: 5, style: 'width:100%;font:inherit', placeholder: '每行一個條件；同義詞用「|」或「或」隔開，例如：\nJava\nSpring Boot | Spring\nSQL | MySQL | Oracle' });
  const job = el('select', { id: 'sjob', onchange: () => { loadPreset(); auto(); } }, new Option('（不指定職缺）', ''));
  const mode = el('select', { onchange: () => auto() }, new Option('全部條件都要命中', 'all'), new Option('命中任一條件', 'any'));
  const yrs = el('input', { type: 'number', min: 0, step: 0.5, style: 'width:64px', oninput: () => auto(500) });
  const unk = el('input', { type: 'checkbox', onchange: () => auto() });
  const ch = el('select', { onchange: () => auto() }, new Option('全部管道', ''));
  const sort = el('select', { onchange: () => auto() }, new Option('投遞時間（先到先看）', 'received'), new Option('命中條件數', 'hits'), new Option('正職年資', 'tenure'), new Option('姓名', 'name'));
  const showAll = el('input', { type: 'checkbox', onchange: () => auto() });
  const scopeBox = el('details', {}, el('summary', { textContent: '搜尋範圍（預設不含自我推薦、連結）' }));
  const msg = el('span', { className: 'msg' });
  scopeBox.addEventListener('change', () => auto()); // 搜尋範圍勾選框是之後才加進來的，用事件委派
  cond.addEventListener('input', () => auto(700));   // 打字停下來 0.7 秒後才搜尋，避免每打一個字就送一次
  // 條件或選項一改就自動重新搜尋（不用再按按鈕）
  let timer = null, seq = 0;
  function auto(ms = 0) { clearTimeout(timer); timer = setTimeout(run, ms); }
  const out = el('div'), cmp = el('div');

  page.append(el('h1', { textContent: '進階搜尋（關鍵字搜尋與並排比較）' }),
    el('p', { className: 'msg', textContent: '不產生分數，也不淘汰任何人；只告訴您每個條件命中了哪個詞、在哪個欄位、原文是什麼。英文要完整單字相符（Java 不會命中 JavaScript）；全形半形、大小寫視為相同。' }),
    el('div', { className: 'filters' }, el('div', { className: 'bar' }, el('label', {}, '職缺 ', job), el('button', { textContent: '帶入該職缺的判定條件', onclick: fill }), el('button', { textContent: '儲存為該職缺的搜尋條件', onclick: savePreset }), el('button', { textContent: '帶入評分條件 →', title: '把目前的條件（每行一條）新增為該職缺的加分條件，到「評分條件設定」調整後再儲存', onclick: toRules })), cond,
      el('div', { className: 'bar' }, el('label', {}, '', mode), el('label', {}, '管道 ', ch), el('label', {}, '正職年資至少 ', yrs, ' 年'), el('label', {}, unk, ' 含年資不明者'), el('label', {}, '排序 ', sort), el('label', {}, showAll, ' 顯示全部履歷（看每個人命中哪些）')),
      scopeBox, el('div', { className: 'bar' }, el('span', { className: 'dim', textContent: '條件或選項一改就會自動重新搜尋。' }), msg)), out, cmp);

  let initP = null;
  const init = () => initP || (initP = doInit()); // 只初始化一次（同時被呼叫也不會重複加選項）
  async function doInit() {
    meta = await (await fetch('/api/search-presets')).json();
    meta.jobs.forEach((j) => job.add(new Option(j.code + ' ' + j.title, j.code)));
    const sc = el('div', {});
    meta.scopes.forEach(([k, label]) => sc.append(el('label', { style: 'margin-right:12px;white-space:nowrap' }, el('input', { type: 'checkbox', value: k, checked: meta.defaultScopes.includes(k) }), ' ' + label)));
    scopeBox.append(sc);
    const r = await (await fetch('/api/resumes')).json();
    [...new Set((Array.isArray(r) ? r : []).flatMap((x) => x.channels))].sort().forEach((c) => ch.add(new Option(c, c)));
  }
  // 「評分條件設定」新增職缺或改名後，重新載入職缺選單（保留目前選的值）
  async function refreshJobs() {
    if (!initP) return;
    await initP;
    const m = await (await fetch('/api/search-presets')).json();
    meta.presets = m.presets; meta.jobs = m.jobs;
    const v = job.value;
    job.replaceChildren(new Option('（不指定職缺）', ''));
    m.jobs.forEach((j) => job.add(new Option(j.code + ' ' + j.title, j.code)));
    job.value = m.jobs.some((j) => j.code === v) ? v : '';
  }
  window.refreshSearchJobs = refreshJobs;

  const scopes = () => [...scopeBox.querySelectorAll('input:checked')].map((i) => i.value);
  function loadPreset() {
    const p = meta.presets.find((x) => x.jobCode === job.value);
    if (p) { cond.value = p.conditions; scopeBox.querySelectorAll('input').forEach((i) => { i.checked = p.scopes.includes(i.value); }); msg.textContent = '已載入該職缺儲存的搜尋條件（' + p.updatedAt.slice(0, 10) + '）'; msg.className = 'msg'; }
  }
  async function fill() { if (!job.value) { msg.textContent = '請先選職缺'; msg.className = 'msg err'; return; } cond.value = (await (await fetch('/api/search-fill?job=' + job.value)).json()).conditions; msg.textContent = '已帶入；可自行增刪，結果會自動更新'; msg.className = 'msg ok'; auto(); }
  async function savePreset() {
    if (!job.value) { msg.textContent = '請先選職缺'; msg.className = 'msg err'; return; }
    const r = await fetch('/api/search-presets', { method: 'POST', headers: H, body: JSON.stringify({ jobCode: job.value, conditions: cond.value, scopes: scopes() }) });
    const j = await r.json();
    msg.textContent = j.ok ? '已儲存（變更會留紀錄）' : j.error; msg.className = 'msg ' + (j.ok ? 'ok' : 'err');
    if (j.ok) meta.presets = (await (await fetch('/api/search-presets')).json()).presets;
  }

  async function run() {
    await init();
    const body = { conditions: cond.value, mode: mode.value, scopes: scopes(), minYears: yrs.value, includeUnknown: unk.checked, channel: ch.value, job: job.value, sort: sort.value, showAll: showAll.checked };
    const my = ++seq;
    const res = await (await fetch('/api/search', { method: 'POST', headers: H, body: JSON.stringify(body) })).json();
    if (my !== seq) return; // 已經有更新的搜尋送出，丟掉這次較舊的結果
    last = res;
    picked = new Set([...picked].filter((k) => last.rows.some((r) => r.key === k))); // 改選項後保留仍在結果中的勾選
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
    out.append(el('h2', { textContent: `結果：${last.shown} / 共 ${last.total} 位` }), el('p', { className: 'msg', textContent: '勾選 2–4 位後按「並排比較」。' }),
      el('div', { className: 'bar' }, el('button', { textContent: '並排比較已勾選的', onclick: compare })));
    const tb = el('tbody');
    for (const r of last.rows) {
      const cb = el('input', { type: 'checkbox', checked: picked.has(r.key), onchange: () => { cb.checked ? picked.add(r.key) : picked.delete(r.key); } });
      tb.append(el('tr', {}, el('td', {}, cb), el('td', { textContent: r.name + (r.passes ? '' : '（未全中）') }), el('td', { textContent: r.jobs.join('、') }), el('td', { textContent: r.channels.join('、') }),
        el('td', { textContent: r.firstReceivedAt.slice(5, 16).replace('T', ' ') }), el('td', { textContent: r.fulltime }), el('td', { textContent: r.judge.map((j) => j.job + ' ' + (ST[j.status] || j.status)).join('、') }),
        el('td', { textContent: last.conditions.length ? r.matchedCount + '/' + last.conditions.length : '—' }), el('td', {}, ...(r.conditions.length ? r.conditions.map(hitCell) : [el('span', { className: 'dim', textContent: '（沒有設定條件）' })]))));
    }
    if (!last.rows.length) tb.append(el('tr', {}, el('td', { colSpan: 9, textContent: '沒有符合的人。可以改成「命中任一條件」，或勾「顯示全部履歷」看每個人命中哪些。' })));
    out.append(el('div', { className: 'wrap' }, window.fxTable([4, 10, 9, 9, 9, 8, 11, 6, 34], el('thead', {}, el('tr', {}, ...['', '姓名', '應徵', '管道', '首次投遞', '正職年資', '判定', '命中', '命中依據（欄位＋原文）'].map((t) => el('th', { textContent: t })))), tb)));
  }

  async function compare() {
    if (picked.size < 2 || picked.size > 4) { msg.textContent = '請勾選 2 到 4 位'; msg.className = 'msg err'; return; }
    await renderCompare(cmp, [...picked], cond.value);
  }

  // 並排比較的畫面（「履歷資料表」勾選後也共用這一段）
  // scrollTo：比較表出現後要捲到哪裡；false＝不捲動（履歷資料表自己維持按鈕位置）
  async function renderCompare(cmp, keys, conditions, scrollTo) {
    const r = await fetch('/api/compare', { method: 'POST', headers: H, body: JSON.stringify({ keys, conditions }) });
    const j = await r.json();
    cmp.replaceChildren();
    if (!j.ok) { cmp.append(el('p', { className: 'err', textContent: j.error })); return; }
    const head = el('tr', {}, el('th', { textContent: '項目' }), ...j.cols.map((c) => el('th', { textContent: c.name })));
    const body = j.rows.map(([f, label]) => el('tr', { style: j.differs[f] ? 'background:#fff7e0' : '' }, el('th', { textContent: label + (j.differs[f] ? ' ≠' : ''), style: 'background:#eef3f9;color:#222;text-align:left' }), ...j.cols.map((c) => el('td', { textContent: c[f], style: 'white-space:pre-line' }))));
    if (j.cols[0].hits.length) j.cols[0].hits.forEach((h, i) => body.push(el('tr', {}, el('th', { textContent: '條件：' + h.alts.join(' 或 '), style: 'background:#eef3f9;color:#222;text-align:left' }), ...j.cols.map((c) => el('td', { textContent: c.hits[i].matched ? '✔ 命中' : '✘ 沒有', className: c.hits[i].matched ? 'ok' : 'err' })))));
    cmp.append(el('h2', { textContent: '並排比較（有差異的項目標成淡黃色）' }), el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([18, ...j.cols.map(() => 82 / j.cols.length)], el('thead', {}, head), el('tbody', {}, ...body))));
    if (scrollTo !== false) (scrollTo || cmp).scrollIntoView({ block: 'start' });
  }

  // 帶到「評分條件設定」：每一行新增為一條加分條件（不會直接儲存）
  function toRules() {
    if (!job.value) { msg.textContent = '請先選要加入的職缺'; msg.className = 'msg err'; return; }
    const groups = cond.value.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s*(?:\||｜|或)\s*/).map((w) => w.trim()).filter(Boolean)).filter((g) => g.length);
    if (!groups.length) { msg.textContent = '請先輸入條件（每行一個）'; msg.className = 'msg err'; return; }
    showPage('p8'); window.addRulesFromSearch(job.value, groups);
  }

  // 從「履歷資料表」的「進階搜尋 →」或「評分條件設定」的「到進階搜尋試搜」帶過來：搜尋詞、管道、年資
  async function openAdvancedSearch(o) {
    await init();
    job.value = o.job || ''; mode.value = 'all'; showAll.checked = !!o.job;
    cond.value = (o.q || '').trim();
    ch.value = o.ch || ''; yrs.value = o.yr || ''; unk.checked = !!o.yu;
    scopeBox.querySelectorAll('input').forEach((i) => { i.checked = meta.defaultScopes.includes(i.value); });
    msg.textContent = o.from === 'rules' ? '已帶入「評分條件設定」這條的關鍵字（顯示全部履歷，看每個人命中哪些）。注意：進階搜尋不套用同義詞表、範圍可自選，結果可能與判定不同；判定結果以「評分條件設定」的試算為準。' : '已帶入「履歷資料表」的搜尋條件；可再加條件（每行一個），結果會自動更新。'; msg.className = 'msg ok';
    await run();
  }

  window.renderCompare = renderCompare;
  window.openAdvancedSearch = openAdvancedSearch;
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p7 = init;
})();
