// 「儀表板」分頁（p10，2026-12-07 依使用者提供的圖製作）：四張數字卡、各職缺招募漏斗、待辦、管道成效比較。
// 2026-12-10 招募區間成效：可依期間（全部／本週／自訂）、職缺、居住縣市、管道、進度篩選；「這段期間收到的履歷」為同一批，
// 追蹤其後續的判定（合格＝系統判定符合必要條件）與覆核決定，標示統計截止日。待辦不受篩選影響。
// 只有彙總數字，不含姓名與聯絡資料；數字與週報同一套算法（/api/dashboard）。每週完整內容、給主管的信、逾期名單在「週報」。
// 另外負責左側選單「履歷覆核」「無法判別」旁的數字徽章（window.refreshBadges）。
(function () {
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) { if (a === 'style' && typeof v === 'object') Object.assign(e.style, v); else e[a] = v; } e.append(...k); return e; };
  const page = document.querySelector('#p10');
  if (!page) return;
  const go = (id) => { if (window.showPage) window.showPage(id); };
  // 前往履歷覆核並套用「覆核」篩選（todo＝待覆核、od＝逾期全部、odw＝逾期本週收件、odb＝逾期積件）
  const goReview = (rv) => { if (window.openReview) window.openReview(rv); else go('p4'); };
  const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 100) + '%');
  const C = { pass: '#2e9d5b', pending: '#e6a23c', fail: '#d9534f', unscored: '#cbd5e1', bar: '#2f4fb0', interview: '#3A78B5', backup: '#D9822B', unsuitable: '#A0559E' };

  document.head.append(el('style', { textContent: [
    '#p10 .dhead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
    '#p10 .dsub{color:#64748b;font-size:13px;margin:2px 0 14px}',
    '#p10 .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:14px}',
    '#p10 .kpi{border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;cursor:pointer;background:#fff}',
    '#p10 .kpi:hover{border-color:#94a3b8}',
    '#p10 .kpi .k{color:#475569;font-size:13px}',
    '#p10 .kpi .v{font-size:30px;font-weight:bold;margin:4px 0;color:#0f172a}',
    '#p10 .kpi .v.red{color:#b00020}',
    '#p10 .kpi .d{color:#94a3b8;font-size:12px}',
    '#p10 .dcard{border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;margin-bottom:14px;background:#fff}',
    '#p10 .dcard h2{font-size:15px;margin:0;border:0;padding:0}',
    '#p10 .chead{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}',
    '#p10 .hint{color:#94a3b8;font-size:12px}',
    '#p10 .lg{font-size:12px;color:#475569}',
    '#p10 .lg i{display:inline-block;width:9px;height:9px;border-radius:2px;margin:0 3px 0 10px;vertical-align:middle}',
    '#p10 .frow{display:grid;grid-template-columns:170px 1fr 44px 210px;gap:10px;align-items:center;padding:5px 0;font-size:13px}',
    '#p10 .frow.h{color:#94a3b8;font-size:12px;padding:0}',
    '#p10 .frings{display:flex;flex-wrap:wrap;gap:18px 40px;margin-top:6px}#p10 .fring{display:grid;grid-template-columns:auto auto;align-items:center;gap:8px 18px}#p10 .fring h3{grid-column:1/-1;margin:0;font-size:14px}#p10 .flist{list-style:none;padding:0;margin:0;font-size:13px}#p10 .flist li{margin:5px 0}#p10 .flist i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:6px;vertical-align:-1px}#p10 svg.dring{display:block}',
    '#p10 .crow{display:grid;grid-template-columns:170px 1fr 44px 110px;gap:10px;align-items:center;padding:5px 0;font-size:13px}',
    '#p10 .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#p10 .track{height:10px;border-radius:5px;background:#f1f5f9;overflow:hidden;display:flex}',
    '#p10 .track span{height:100%}',
    '#p10 .num{text-align:right;font-weight:bold}',
    '#p10 .dec{color:#64748b;font-size:12px;text-align:right}',
    '#p10 .dec b{color:#0f172a}',
    '#p10 .tag{font-size:11px;background:#e0e7ff;color:#3730a3;border-radius:4px;padding:0 5px;margin-left:6px}',
    '#p10 .tag.dim{background:#f1f5f9;color:#64748b}',
    '#p10 .todo{display:flex;justify-content:space-between;align-items:center;padding:8px 6px;border-bottom:1px solid #f1f5f9;cursor:pointer;font-size:13px}',
    '#p10 .todo:hover{background:#f8fafc}',
    '#p10 .todo:last-child{border-bottom:0}',
    '#p10 .pill{min-width:26px;text-align:center;border-radius:10px;padding:0 8px;font-size:12px;font-weight:bold;background:#f1f5f9;color:#334155}',
    '#p10 .pill.red{background:#fee2e2;color:#b00020}',
    '#p10 .pill.ok{background:none;color:#2e9d5b;font-size:15px}',
    '#p10 h3{font-size:13px;margin:10px 0 2px;color:#334155}',
    '#p10 .fbar{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:flex-end;margin-bottom:12px}',
    '#p10 .fbar label{display:flex;flex-direction:column;font-size:12px;color:#4c6658;gap:2px}',
    '#p10 .fbar select,#p10 .fbar input{font-size:13px;padding:4px 6px;margin:0}',
    '#p10 .fbar .on2{outline:2px solid var(--accent,#236c4d)}',
    '#p10 .steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}',
    '#p10 .step{border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px;background:#fbfdf9}',
    '#p10 .step .k{font-size:12px;color:#4c6658}',
    '#p10 .step .v{font-size:22px;font-weight:bold}',
    '#p10 .step .r{font-size:12px;color:#94a3b8}',
    '#p10 .ftag{display:inline-block;font-size:12px;background:#e6f2e9;color:#1b563d;border-radius:4px;padding:0 6px;margin-left:6px}',
    '@media (max-width:900px){#p10 .frow{grid-template-columns:110px 1fr 36px}#p10 .frow .dec{grid-column:1/-1;text-align:left}#p10 .crow{grid-template-columns:110px 1fr 36px 90px}}',
  ].join('\n') }));

  let scope = 'all';
  const segAll = el('button', { type: 'button', textContent: '全部', className: 'primary' });
  const segWeek = el('button', { type: 'button', textContent: '本週' });
  const segRange = el('button', { type: 'button', textContent: '自訂期間' });
  segAll.onclick = () => { scope = 'all'; load(); };
  segWeek.onclick = () => { scope = 'week'; load(); };
  segRange.onclick = () => { scope = 'range'; load(); };
  const sub = el('div', { className: 'dsub' });
  const body = el('div', {}, el('p', { className: 'dim', textContent: '載入中…' }));
  // 篩選列：自訂期間的起訖、職缺、居住縣市、管道、進度（人資覆核決定）
  const fFrom = el('input', { type: 'date' });
  const fTo = el('input', { type: 'date' });
  const opt = (v, t) => el('option', { value: v, textContent: t });
  const fJob = el('select', {}, opt('', '全部職缺'));
  const fCounty = el('select', {}, opt('', '全部縣市'));
  const fChannel = el('select', {}, opt('', '全部管道'));
  const fProg = el('select', {}, opt('', '全部'), opt('todo', '待覆核'), opt('面試', '面試'), opt('備取', '備取'), opt('不適合', '不適合'));
  const dates = el('span', { style: { display: 'none', gap: '8px' } }, el('label', {}, '起', fFrom), el('label', {}, '迄', fTo));
  const clear = el('button', { type: 'button', textContent: '清除篩選', onclick: () => { fJob.value = fCounty.value = fChannel.value = fProg.value = ''; load(); } });
  for (const x of [fFrom, fTo, fJob, fCounty, fChannel, fProg]) x.onchange = () => load();
  const fbar = el('div', { className: 'fbar' }, dates, el('label', {}, '職缺', fJob), el('label', {}, '居住縣市', fCounty), el('label', {}, '管道（履歷來源）', fChannel), el('label', {}, '進度（人資覆核）', fProg), clear);
  page.append(el('div', { className: 'dhead' }, el('div', {}, el('h1', { textContent: '儀表板', style: { margin: '0' } }), sub)), el('div', { className: 'bar subtabs' }, segAll, segWeek, segRange), fbar, body);
  const fill = (sel, list, label) => { const v = sel.value; sel.replaceChildren(opt('', label), ...list.map(([val, t]) => opt(val, t))); sel.value = list.some(([val]) => val === v) ? v : ''; };
  let asOfSeen = '';

  const kpi = (k, v, d, to, red) => el('div', { className: 'kpi', title: '點一下前往', onclick: () => (typeof to === 'function' ? to() : go(to)) }, el('div', { className: 'k', textContent: k }), el('div', { className: 'v' + (red ? ' red' : ''), textContent: String(v) }), el('div', { className: 'd', textContent: d }));
  const card = (title, hint, ...k) => el('div', { className: 'dcard' }, el('div', { className: 'chead' }, el('h2', { textContent: title }), hint), ...k);

  // 各職缺招募漏斗（2026-12-16 依使用者要求）：下拉選單選一個職缺，兩張環形圖＝必要條件判定（系統）與覆核決定（人資）；
  // 數字沿用 /api/dashboard 的 jobs（buildReport），不另算
  const SVGNS = 'http://www.w3.org/2000/svg';
  const sv = (t, a, ...k) => { const e = document.createElementNS(SVGNS, t); for (const [x, v] of Object.entries(a)) e.setAttribute(x, String(v)); e.append(...k); return e; };
  function ring(slices, size, center) {
    const total = slices.reduce((n, x) => n + x.v, 0), c = size / 2, R = c - 2, r0 = R * 0.62;
    const pt = (rad, a) => (c + rad * Math.cos(a)).toFixed(2) + ' ' + (c + rad * Math.sin(a)).toFixed(2);
    const tip = (x) => sv('title', {}, x.name + '：' + x.v + ' 人（' + (total ? Math.round((x.v / total) * 100) : 0) + '%）');
    const svg = sv('svg', { width: size, height: size, viewBox: '0 0 ' + size + ' ' + size, role: 'img', class: 'dring' });
    if (!total) svg.append(sv('circle', { cx: c, cy: c, r: (R + r0) / 2, fill: 'none', stroke: '#e3ebe5', 'stroke-width': R - r0 }));
    let a = -Math.PI / 2;
    for (const x of slices) {
      if (!x.v) continue;
      if (x.v === total) { svg.append(sv('circle', { cx: c, cy: c, r: (R + r0) / 2, fill: 'none', stroke: x.color, 'stroke-width': R - r0 }, tip(x))); break; }
      const b = a + (x.v / total) * Math.PI * 2, big = b - a > Math.PI ? 1 : 0;
      svg.append(sv('path', { d: 'M' + pt(R, a) + ' A' + R + ' ' + R + ' 0 ' + big + ' 1 ' + pt(R, b) + ' L' + pt(r0, b) + ' A' + r0 + ' ' + r0 + ' 0 ' + big + ' 0 ' + pt(r0, a) + ' Z', fill: x.color, stroke: '#fff', 'stroke-width': 2, 'stroke-linejoin': 'round' }, tip(x)));
      a = b;
    }
    svg.append(sv('text', { x: c, y: c + 4, 'text-anchor': 'middle', 'font-size': size / 6, 'font-weight': 'bold', fill: '#213D33' }, String(center[0])),
      sv('text', { x: c, y: c + size / 8 + 4, 'text-anchor': 'middle', 'font-size': size / 13, fill: '#4C6658' }, center[1]));
    return svg;
  }
  const ringBox = (title, slices, center) => {
    const total = slices.reduce((n, x) => n + x.v, 0);
    return el('div', { className: 'fring' }, el('h3', { textContent: title }), ring(slices, 170, center),
      el('ul', { className: 'flist' }, ...slices.map((x) => el('li', {}, el('i', { style: { background: x.color } }), x.name + '：', el('b', { textContent: String(x.v) }), ' 人' + (total ? '（' + Math.round((x.v / total) * 100) + '%）' : '')))));
  };
  let funJob = '';
  function funnel(d) {
    const sel = el('select', { title: '選擇職缺' }, ...d.jobs.map((j) => opt(j.code, j.title + (j.closed ? '（不再招募）' : ''))));
    if (!d.jobs.some((j) => j.code === funJob)) funJob = fJob.value && d.jobs.some((j) => j.code === fJob.value) ? fJob.value : (d.jobs[0] || {}).code || '';
    sel.value = funJob;
    const body = el('div', { className: 'frings' });
    const draw = () => {
      const j = d.jobs.find((x) => x.code === funJob);
      if (!j) { body.replaceChildren(el('p', { className: 'dim', textContent: '沒有職缺。' })); return; }
      const decided = j.interview + j.backup + j.unsuitable;
      body.replaceChildren(
        ringBox('必要條件判定（系統）', [{ name: '符合', color: C.pass, v: j.pass }, { name: '條件待確認', color: C.pending, v: j.pending }, { name: '未達', color: C.fail, v: j.fail }, ...(j.unscored ? [{ name: '未評分', color: C.unscored, v: j.unscored }] : [])], [j.people, '應徵人數']),
        ringBox('覆核決定（人資）', [{ name: '面試', color: C.interview, v: j.interview }, { name: '備取', color: C.backup, v: j.backup }, { name: '不適合', color: C.unsuitable, v: j.unsuitable }, { name: '待覆核', color: C.unscored, v: Math.max(0, j.people - decided) }], [decided, '已標決定']));
    };
    sel.onchange = () => { funJob = sel.value; draw(); };
    draw();
    return card('各職缺招募漏斗', el('label', {}, '職缺 ', sel), body);
  }

  function todo(d) {
    const t = d.todo;
    const row = (label, n, to, hot) => el('div', { className: 'todo', onclick: () => (typeof to === 'function' ? to() : go(to)), title: '點一下前往' }, el('span', { textContent: label }),
      n ? el('span', { className: 'pill' + (hot ? ' red' : ''), textContent: String(n) }) : el('span', { className: 'pill ok', textContent: '✓', title: '沒有待處理' }));
    return card('待辦',
      row('逾期：本週收件（超過 ' + d.overdueDays + ' 天、未決定且未勾已回覆）', t.overdueWeek, () => goReview('odw'), true),
      row('逾期積件：上週以前收件、仍未處理', t.overdueBacklog, () => goReview('odb'), true),
      row('待覆核（人資還沒標決定）', t.undecided, () => goReview('todo')),
      row('待確認的疑似重複', t.dupPending, 'p6'),
      row('無法判別郵件（郵件匣）', t.unknownMails, 'p3u'),
      t.retention ? row('超過保存期限（' + t.retention.months + ' 個月）的應徵者', t.retention.count, 'p9') : '');
  }

  function channels(d) {
    const max = Math.max(1, ...d.channelGroups.flatMap((g) => g.channels.map((c) => c.resumes)));
    const groups = d.channelGroups.map((g) => el('div', {},
      el('h3', { textContent: g.type === '未對應職缺' ? '未對應職缺' : g.type + '職缺' }), el('div', { className: 'hint', textContent: g.note }),
      ...g.channels.map((c) => el('div', { className: 'crow' },
        el('div', { className: 'nm' }, c.name, g.best && g.best.name === c.name ? el('span', { className: 'tag', textContent: '品質最好' }) : '', c.small ? el('span', { className: 'tag dim', textContent: '樣本少' }) : ''),
        el('div', { className: 'track' }, el('span', { style: { width: (c.resumes / max) * 100 + '%', background: C.bar }, title: c.resumes + ' 封' })),
        el('div', { className: 'num', textContent: String(c.resumes) }),
        el('div', { className: 'dec' }, '符合率 ', el('b', { textContent: pct(c.passRate) }))))));
    if (!groups.length) groups.push(el('p', { className: 'dim', textContent: '這段期間沒有履歷。' }));
    return card('管道成效比較', '', ...groups);
  }

  // 「區間成效（這段期間收到的履歷）」卡片已依使用者要求移除（2026-12-16，維持移除；API 的 cohort 保留）

  async function load() {
    segAll.classList.toggle('primary', scope === 'all'); segWeek.classList.toggle('primary', scope === 'week'); segRange.classList.toggle('primary', scope === 'range');
    dates.style.display = scope === 'range' ? 'flex' : 'none';
    const q = new URLSearchParams({ scope });
    if (scope === 'range') { if (fFrom.value) q.set('from', fFrom.value); if (fTo.value) q.set('to', fTo.value); }
    [['job', fJob], ['county', fCounty], ['channel', fChannel], ['progress', fProg]].forEach(([k, x]) => { if (x.value) q.set(k, x.value); x.classList.toggle('on2', !!x.value); });
    let d;
    try { d = await (await fetch('/api/dashboard?' + q)).json(); } catch (e) { body.replaceChildren(el('p', { className: 'msg err', textContent: '讀取失敗：' + e })); return; }
    if (d.error) { body.replaceChildren(el('p', { className: 'msg err', textContent: d.error })); return; }
    // 選單選項（職缺一律列全部職缺）；基準日改了，自訂期間的迄日跟著新基準日
    fill(fJob, Object.entries(window.jobNames || {}), '全部職缺');
    fill(fCounty, d.options.counties.map((x) => [x, x]), '全部縣市');
    fill(fChannel, d.options.channels.map((x) => [x, x]), '全部管道');
    if (d.asOf !== asOfSeen) { asOfSeen = d.asOf; if (scope !== 'range' || !fTo.value) fTo.value = d.asOf; }
    const fl = d.filter || {};
    const tags = [fl.job && window.jobName(fl.job), fl.county, fl.channel, fl.progress && (fl.progress === 'todo' ? '待覆核' : fl.progress)].filter(Boolean);
    sub.replaceChildren((scope === 'all' ? '全部已匯入資料' : (scope === 'week' ? '本週 ' : '期間 ') + (d.from === '0000-01-01' ? '最早' : d.from) + ' ～ ' + (d.to === '9999-12-31' ? '最新' : d.to)) + '　·　統計截止日 ' + d.asOf, ...tags.map((t) => el('span', { className: 'ftag', textContent: t })));
    const k = d.kpi;
    body.replaceChildren(
      el('div', { className: 'kpis' },
        kpi('投遞人數', k.people, '不重複的人；履歷信 ' + k.resumes + ' 封（同一人投多封、多個職缺都算 1 位）', 'p1'),
        kpi('符合人數', k.pass, '各職缺合計；同一人投兩職缺各計 1', 'p4'),
        kpi('待覆核（人資）', k.undecided, '人資還沒標決定', () => goReview('todo')),
        kpi('逾期未回覆', k.overdue, '本週收件 ' + k.overdueWeek + '、積件 ' + k.overdueBacklog + '（超過 ' + d.overdueDays + ' 天仍未處理）', () => goReview('od'), k.overdue > 0)),
      todo(d), funnel(d), channels(d)); // 2026-12-16：區間成效移除、待辦移到招募漏斗前 // 「週報／前往週報 →」卡片已依使用者要求移除（2026-12-16，維持移除）
    setBadges(d.todo);
  }

  // 左側選單的數字徽章：履歷覆核＝尚未決定、無法判別郵件＝郵件匣封數
  function setBadges(t) {
    if (!t) return;
    const put = (id, n) => { const b = document.getElementById(id); if (!b) return; b.hidden = !n; b.textContent = n > 999 ? '999+' : String(n); };
    // 提醒數字（2026-12-16 依使用者要求統一）：一律紅色、0 不顯示；左側選單的數字＝底下各子分頁需要處理的合計
    window.lastTodo = t;
    // 履歷覆核：待覆核＋面試／備取／不適合還沒勾「已回覆」的人；勾了已回覆才減少（2026-12-16）
    const q = t.reviewQueue ?? t.undecided, u = t.unreplied || {};
    put('nb2', q + (u['面試'] || 0) + (u['備取'] || 0) + (u['不適合'] || 0));
    document.querySelectorAll('.nbd').forEach((b) => { const n = u[b.dataset.dec] || 0; b.hidden = !n; b.textContent = n > 999 ? '999+' : String(n); }); put('nb3', (t.unknownMails || 0) + (t.dupPending || 0)); put('nbunk', t.unknownMails); put('nbfix', t.dupPending);
    document.querySelectorAll('.nbq').forEach((b) => { b.hidden = !q; b.textContent = q > 999 ? '999+' : String(q); });
  }
  let badgeSeq = 0;
  window.refreshBadges = async () => {
    const my = ++badgeSeq;
    try { const d = await (await fetch('/api/dashboard?scope=all')).json(); if (my === badgeSeq && d.todo) setBadges(d.todo); } catch (e) { /* 徽章失敗不影響操作 */ }
  };
  window.refreshBadges();

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p10 = load;
})();
