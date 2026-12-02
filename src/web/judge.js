// 「判定結果」分頁：每職缺的符合／待確認／未達、加分分數、逐條理由與履歷原文引用、跨職缺推薦。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const LABEL = { pass: '符合', pending: '待確認', fail: '未達' };
  const COLOR = { pass: '#1b7a2b', pending: '#a15c00', fail: '#b00020' };
  const ICON = { pass: '✔', pending: '？', fail: '✘' };
  let data = null;

  const badge = (s) => el('span', { textContent: LABEL[s], style: `background:${COLOR[s]};color:#fff;padding:1px 8px;border-radius:10px;font-size:12px;white-space:nowrap` });
  const htmlLine = (h) => { const d = el('div', { className: 'ev' }); d.innerHTML = h; return d; }; // 內容在伺服器端已跳脫，只含 <mark>

  function detail(r) {
    const box = el('div', { className: 'jd' });
    box.append(el('div', { className: 'sub', textContent: r.rankReason }));
    box.append(el('b', { textContent: '必要條件' }));
    for (const m of r.must) {
      const d = el('div', { className: 'm' }, el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }));
      for (const e of m.evidence) d.append(htmlLine(e));
      box.append(d);
    }
    box.append(el('b', { textContent: `加分條件（${r.bonusCount}/${r.bonusTotal} 分）` }));
    if (!r.bonus.length) box.append(el('div', { className: 'dim', textContent: '沒有符合的加分條件' }));
    for (const b of r.bonus) box.append(el('div', { className: 'm' }, el('b', { textContent: '＋1 ' + b.label }), htmlLine(b.evidence)));
    return box;
  }

  function render() {
    const root = $('#p4body');
    root.replaceChildren();
    if (!data) return;
    const job = $('#jjob').value, st = $('#jst').value;
    root.append(el('p', { className: 'msg', textContent: `規則版本 ${data.rulesVersion}（暫定）。必要條件決定符合／待確認／未達；加分條件每條 1 分，只用來排序，分數高者先，同分依投遞時間先到先排。履歷沒寫＝待確認；不產生淘汰，未達也保留紀錄。` }));
    for (const j of data.jobs) {
      if (job && j.code !== job) continue;
      const rows = j.rows.filter((r) => !st || r.status === st);
      const head = el('h2', { textContent: `${j.code} ${j.title}` });
      head.append(el('small', { textContent: `　符合 ${j.counts.pass}｜待確認 ${j.counts.pending}｜未達 ${j.counts.fail}　` }));
      const rule = data.rules[j.code];
      head.append(el('details', { style: 'display:inline;font-weight:normal;font-size:12px' }, el('summary', { textContent: '看這個職缺的規則', style: 'display:inline;cursor:pointer;color:#2f5d8a' }),
        el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })));
      root.append(head);
      const tb = el('tbody');
      for (const r of rows) {
        const flags = el('div', {}, ...r.flags.map((f) => el('div', { className: f.level === 'warn' ? 'warn' : 'dim', textContent: '⚑ ' + f.text, style: 'cursor:default' })));
        tb.append(el('tr', {}, el('td', { textContent: r.rank ?? '' }), el('td', { textContent: r.name + (r.submissions > 1 ? `（${r.submissions} 次投遞）` : '') }),
          el('td', { textContent: r.channels.join('、') + ' · ' + r.firstReceivedAt.slice(5, 10) }), el('td', {}, badge(r.status)), el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }),
          el('td', {}, el('details', {}, el('summary', { textContent: r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }), detail(r))),
          el('td', {}, flags), el('td', { textContent: r.decision ? r.decision + (r.reason ? '：' + r.reason : '') : '' })));
      }
      root.append(el('div', { className: 'wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['名次', '姓名', '管道·首投', '狀態', '加分', '必要條件／理由', '提醒', '人工標記'].map((t) => el('th', { textContent: t })))), tb)));
      if (!rows.length) tb.append(el('tr', {}, el('td', { colSpan: 8, textContent: '沒有符合條件的人' })));
    }
    const recs = data.recommended.filter((r) => !job || r.targetJob === job);
    root.append(el('h2', { textContent: '跨職缺推薦（另列，不計入該職缺的符合人數）' }));
    root.append(el('p', { className: 'msg', textContent: '這些人沒有投該職缺，但必要條件全部符合。' }));
    const tb2 = el('tbody');
    for (const r of recs) tb2.append(el('tr', {}, el('td', { textContent: r.name }), el('td', { textContent: '應徵：' + r.appliedJobs.join('、') }), el('td', { textContent: '推薦：' + r.targetJob + ' ' + (data.jobs.find((j) => j.code === r.targetJob) || {}).title }),
      el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }), el('td', {}, el('details', {}, el('summary', { textContent: '看理由' }), detail({ rankReason: '', must: r.must, bonus: r.bonus, bonusCount: r.bonusCount, bonusTotal: r.bonusTotal })))));
    if (!recs.length) tb2.append(el('tr', {}, el('td', { colSpan: 5, textContent: '目前沒有跨職缺推薦' })));
    root.append(el('div', { className: 'wrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['姓名', '原應徵', '推薦職缺', '加分', '理由'].map((t) => el('th', { textContent: t })))), tb2)));
  }

  async function load() {
    const j = await (await fetch('/api/judgements')).json();
    data = j.jobs ? j : null;
    const sel = $('#jjob'), cur = sel.value;
    sel.replaceChildren(new Option('全部', ''));
    if (data) data.jobs.forEach((x) => sel.add(new Option(x.code + ' ' + x.title, x.code)));
    sel.value = cur;
    render();
  }

  const page = $('#p4');
  page.append(el('h1', { textContent: '判定結果（必要條件與加分）' }),
    el('div', { className: 'bar' }, el('label', {}, '職缺 ', el('select', { id: 'jjob', onchange: render })),
      el('label', {}, '狀態 ', el('select', { id: 'jst', onchange: render }, new Option('全部', ''), new Option('符合', 'pass'), new Option('待確認', 'pending'), new Option('未達', 'fail')))),
    el('div', { id: 'p4body' }));
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p4 = load;
  window.reloadJudge = load;
})();
