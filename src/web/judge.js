// 「判定結果」分頁：每職缺的符合／待確認／未達、加分分數、逐條理由與履歷原文引用、跨職缺推薦。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const LABEL = { pass: '符合', pending: '待確認', fail: '未達' };
  const COLOR = { pass: '#1b7a2b', pending: '#a15c00', fail: '#b00020' };
  const ICON = { pass: '✔', pending: '？', fail: '✘' };
  let data = null;
  let byKey = new Map(); // 候選人鍵（職缺:電話）→ 履歷資料表那一列（同一套篩選條件）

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

  let rtok = 0;
  async function render() {
    const tok = ++rtok;
    const qKeys = await window.quickKeys($('#jq').value); // 搜尋框與「進階搜尋」同一套比對（伺服器端）
    if (tok !== rtok) return; // 打字很快時，只畫最後一次
    const root = $('#p4body');
    root.replaceChildren();
    if (!data) return;
    const job = $('#jjob').value, st = $('#jst').value;
    const f = filters(), ch = f.ch, active = Object.entries(f).some(([k, v]) => k !== 'yu' && String(v).trim());
    f.qKeys = qKeys;
    f.ch = ''; // 管道看這個職缺本身的投遞管道（r.channels），不看此人其他職缺的
    const keep = (key, channels) => {
      if (ch && !(channels || []).includes(ch)) return false;
      const d = byKey.get(key);
      return d ? window.matchResume(d, f) : !active;
    };
    let shown = 0, total = 0;
    root.append(el('p', { className: 'msg', textContent: `規則版本 ${data.rulesVersion}（暫定）。必要條件決定符合／待確認／未達；加分條件每條 1 分，只用來排序，分數高者先，同分依投遞時間先到先排。履歷沒寫＝待確認；不產生淘汰，未達也保留紀錄。篩選條件只影響「顯示哪些人」，不改變判定與名次。` }));
    for (const j of data.jobs) {
      if (job && j.code !== job) continue;
      total += j.rows.length;
      const rows = j.rows.filter((r) => (!st || r.status === st) && keep(r.key, r.channels));
      shown += rows.length;
      const head = el('h2', { textContent: `${j.code} ${j.title}` });
      if (j.closed) head.append(el('span', { className: 'warn', style: 'font-size:13px;cursor:default', textContent: '［已關閉：不接受其他職缺的推薦］' }));
      head.append(el('small', { textContent: `　符合 ${j.counts.pass}｜待確認 ${j.counts.pending}｜未達 ${j.counts.fail}` + (rows.length !== j.rows.length ? `｜篩選後顯示 ${rows.length} 位` : '') + '　' }));
      const rule = data.rules[j.code];
      head.append(el('details', { style: 'display:inline;font-weight:normal;font-size:12px' }, el('summary', { textContent: '看這個職缺的規則', style: 'display:inline;cursor:pointer;color:#2f5d8a' }),
        el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })));
      root.append(head);
      const tb = el('tbody');
      for (const r of rows) {
        const flags = el('div', {}, ...r.flags.map((f) => el('div', { className: f.level === 'warn' ? 'warn' : 'dim', textContent: '⚑ ' + f.text, style: 'cursor:default' })));
        const rk = r.rank ?? (r.pendingRank ? '待' + r.pendingRank : '');
        tb.append(el('tr', {}, el('td', { textContent: rk, title: r.rank ? '名次（只給符合者）' : r.pendingRank ? '待確認中的順序（不是名次）：確認後才會有正式名次' : '' }), el('td', { textContent: r.name + (r.submissions > 1 ? `（${r.submissions} 次投遞）` : '') }),
          el('td', { textContent: r.channels.join('、') + ' · ' + r.firstReceivedAt.slice(5, 10) }), el('td', {}, badge(r.status)), el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }),
          el('td', {}, el('details', {}, el('summary', { textContent: r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }), detail(r))),
          el('td', {}, flags), el('td', { textContent: r.decision ? r.decision + (r.reason ? '：' + r.reason : '') : '' })));
      }
      root.append(el('div', { className: 'wrap' }, window.fxTable([5.5, 11, 16, 7.5, 5.5, 17, 27.5, 10], el('thead', {}, el('tr', {}, ...['名次', '姓名', '管道·首投', '狀態', '加分', '必要條件／理由', '提醒', '人工標記'].map((t) => el('th', { textContent: t })))), tb)));
      if (!rows.length) tb.append(el('tr', {}, el('td', { colSpan: 8, textContent: '沒有符合條件的人' })));
    }
    $('#jcount').textContent = `顯示 ${shown} / 共 ${total} 位`;
    const recs = data.recommended.filter((r) => (!job || r.targetJob === job) && keep(r.key, (byKey.get(r.key) || {}).channels));
    root.append(el('h2', { textContent: '跨職缺推薦（另列，不計入該職缺的符合人數）' }));
    root.append(el('p', { className: 'msg', textContent: '這些人沒有投該職缺。「建議推薦」＝該職缺的必要條件全部符合；「可能適合」＝沒有未達、但有條件待確認（且至少一條已符合，暫定）。每條都附履歷原文引用。' }));
    const title = (code) => (data.jobs.find((j) => j.code === code) || {}).title || '';
    // 每條必要條件：狀態、理由，並直接列出第一段原文引用；其餘依據可展開
    const reasonCell = (r) => el('td', {}, ...r.must.map((m) => el('div', { className: 'm' },
      el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }),
      ...m.evidence.slice(0, 1).map(htmlLine))),
      el('details', {}, el('summary', { textContent: '看全部依據與加分' }), detail({ rankReason: '', must: r.must, bonus: r.bonus, bonusCount: r.bonusCount, bonusTotal: r.bonusTotal })));
    for (const [tier, label, empty] of [['recommend', '建議推薦（必要條件全符合）', '目前沒有建議推薦'], ['possible', '可能適合（有待確認、無未達）', '目前沒有可能適合的人']]) {
      const list = recs.filter((r) => r.tier === tier);
      root.append(el('h3', { textContent: `${label}：${list.length} 筆` }));
      const tb2 = el('tbody');
      for (const r of list) tb2.append(el('tr', {}, el('td', { textContent: r.name }), el('td', { textContent: '應徵：' + r.appliedJobs.map((c) => c + ' ' + title(c)).join('、') }),
        el('td', { textContent: r.targetJob + ' ' + title(r.targetJob) }), el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }), reasonCell(r)));
      if (!list.length) tb2.append(el('tr', {}, el('td', { colSpan: 5, textContent: empty })));
      root.append(el('div', { className: 'wrap' }, window.fxTable([10, 17, 15, 6, 52], el('thead', {}, el('tr', {}, ...['姓名', '原應徵', '推薦職缺', '加分', '理由與原文引用'].map((t) => el('th', { textContent: t })))), tb2)));
    }

    // 人才庫回撈（暫定）：曾標備取／不適合、目前符合其他開放中職缺的人
    const talent = (data.talent || []).filter((r) => (!job || r.targetJob === job) && keep(r.key, (byKey.get(r.key) || {}).channels));
    root.append(el('h2', { textContent: `人才庫回撈：${talent.length} 筆` }));
    root.append(el('p', { className: 'msg', textContent: `曾被您標「${(data.talentDecisions || []).join('」或「')}」的人，目前符合其他開放中職缺的全部必要條件（暫定）。在「評分條件設定」重新開放職缺或修改條件時，若有人因此變成符合，也會主動提醒。只提醒，不會改動您先前的決定與理由。` }));
    const tb3 = el('tbody');
    for (const r of talent) tb3.append(el('tr', {}, el('td', { textContent: r.name }),
      el('td', {}, ...r.previous.map((p) => el('div', { textContent: p.job + ' ' + title(p.job) + '：' + p.decision + (p.reason ? '（' + p.reason + '）' : '') }))),
      el('td', { textContent: r.targetJob + ' ' + title(r.targetJob) }),
      el('td', {}, ...r.must.map((m) => el('div', { className: 'm' }, el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }), ...m.evidence.slice(0, 1).map(htmlLine))))));
    if (!talent.length) tb3.append(el('tr', {}, el('td', { colSpan: 4, textContent: '目前沒有。標過備取或不適合的人，若符合其他開放中的職缺，會出現在這裡。' })));
    root.append(el('div', { className: 'wrap' }, window.fxTable([10, 27, 15, 48], el('thead', {}, el('tr', {}, ...['姓名', '先前的決定（理由）', '目前符合的職缺', '必要條件與原文引用'].map((t) => el('th', { textContent: t })))), tb3)));
  }

  // 與「履歷資料表」相同的篩選條件（比對規則共用 window.matchResume）
  const filters = () => ({ q: $('#jq').value, ch: $('#jch').value, yr: $('#jyr').value, yu: $('#jyu').checked, cs: $('#jcs').value, ck: $('#jcert').value, lk: $('#jlang').value, st: $('#jsal').value, lo: $('#jsmin').value, hi: $('#jsmax').value });
  function salaryUi() {
    const on = ['月薪', '時薪'].includes($('#jsal').value);
    $('#jsmin').disabled = !on; $('#jsmax').disabled = !on;
    if (!on) { $('#jsmin').value = ''; $('#jsmax').value = ''; }
  }

  async function load() {
    const [j, res] = await Promise.all([(await fetch('/api/judgements')).json(), fetch('/api/resumes').then((r) => r.json())]);
    data = j.jobs ? j : null;
    byKey = new Map();
    for (const d of Array.isArray(res) ? res : []) for (const x of d.jobs) byKey.set(x.candidateKey, d);
    const sel = $('#jjob'), cur = sel.value;
    sel.replaceChildren(new Option('全部', ''));
    if (data) data.jobs.forEach((x) => sel.add(new Option(x.code + ' ' + x.title, x.code)));
    sel.value = cur;
    const cc = $('#jch'), cv = cc.value;
    cc.replaceChildren(new Option('全部', ''));
    [...new Set((Array.isArray(res) ? res : []).flatMap((d) => d.channels))].sort().forEach((x) => cc.add(new Option(x, x)));
    cc.value = cv;
    render();
  }

  const num = (id, w, step) => el('input', { id, type: 'number', min: 0, step: step || 'any', style: `width:${w}px`, oninput: render });
  const txt = (id, ph, w) => el('input', { id, placeholder: ph, style: `width:${w}px`, oninput: render });
  const page = $('#p4');
  page.append(el('h1', { textContent: '判定結果（必要條件與加分）' }),
    el('div', { className: 'bar' }, el('label', {}, '職缺 ', el('select', { id: 'jjob', onchange: render })),
      el('label', {}, '狀態 ', el('select', { id: 'jst', onchange: render }, new Option('全部', ''), new Option('符合', 'pass'), new Option('待確認', 'pending'), new Option('未達', 'fail'))),
      el('label', {}, '搜尋 ', txt('jq', '姓名、技能或經歷內容', 180)), el('span', { className: 'msg', id: 'jcount' })),
    el('div', { className: 'bar filters' },
      el('label', {}, '管道 ', el('select', { id: 'jch', onchange: render }, new Option('全部', ''))),
      el('label', {}, '正職年資至少 ', num('jyr', 64, 0.5), ' 年'),
      el('label', {}, el('input', { type: 'checkbox', id: 'jyu', onchange: render }), ' 含年資不明者'),
      el('label', {}, '證照 ', el('select', { id: 'jcs', onchange: render }, new Option('不限', ''), new Option('有證照', 'has'), new Option('無證照', 'none')), txt('jcert', '關鍵字，如 TOC-QA', 130)),
      el('label', {}, '語言 ', txt('jlang', '如 英文、日文', 110)),
      el('label', {}, '期望薪資 ', el('select', { id: 'jsal', onchange: () => { salaryUi(); render(); } }, new Option('全部', ''), new Option('月薪', '月薪'), new Option('時薪', '時薪'), new Option('面議', '面議'), new Option('未填', '未填')),
        ' ', num('jsmin', 80), ' ～ ', num('jsmax', 80)),
      el('button', { textContent: '重設條件', onclick: () => { for (const id of ['jjob', 'jst', 'jq', 'jch', 'jyr', 'jcs', 'jcert', 'jlang', 'jsal', 'jsmin', 'jsmax']) $('#' + id).value = ''; $('#jyu').checked = false; salaryUi(); render(); } })),
    el('div', { id: 'p4body' }));
  $('#jsmin').placeholder = '最低'; $('#jsmax').placeholder = '最高';
  salaryUi();
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p4 = load;
  window.reloadJudge = load;
})();
