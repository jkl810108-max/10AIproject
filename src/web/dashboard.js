// 「儀表板」分頁（p10，2026-12-07 依使用者提供的圖製作）：四張數字卡、各職缺招募漏斗、待辦、管道成效比較。
// 只有彙總數字，不含姓名與聯絡資料；數字與週報同一套算法（/api/dashboard）。每週完整內容、給主管的信、逾期名單在「週報」。
// 另外負責左側選單「履歷覆核」「無法判斷郵件」旁的數字徽章（window.refreshBadges）。
(function () {
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) { if (a === 'style' && typeof v === 'object') Object.assign(e.style, v); else e[a] = v; } e.append(...k); return e; };
  const page = document.querySelector('#p10');
  if (!page) return;
  const go = (id) => { if (window.showPage) window.showPage(id); };
  // 前往履歷覆核並套用「覆核」篩選（todo＝尚未覆核、od＝逾期全部、odw＝逾期本週收件、odb＝逾期積件）
  const goReview = (rv) => { if (window.openReview) window.openReview(rv); else go('p4'); };
  const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 100) + '%');
  const C = { pass: '#2e9d5b', pending: '#e6a23c', fail: '#d9534f', unscored: '#cbd5e1', bar: '#2f4fb0' };

  document.head.append(el('style', { textContent: [
    '#p10 .dhead{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}',
    '#p10 .dsub{color:#64748b;font-size:13px;margin:2px 0 14px}',
    '#p10 .seg{display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden}',
    '#p10 .seg button{border:0;border-radius:0;background:#fff;padding:5px 16px;margin:0}',
    '#p10 .seg button.on{background:#1e293b;color:#fff}',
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
    '@media (max-width:900px){#p10 .frow{grid-template-columns:110px 1fr 36px}#p10 .frow .dec{grid-column:1/-1;text-align:left}#p10 .crow{grid-template-columns:110px 1fr 36px 90px}}',
  ].join('\n') }));

  let scope = 'all';
  const segAll = el('button', { type: 'button', textContent: '全部', className: 'on' });
  const segWeek = el('button', { type: 'button', textContent: '本週' });
  segAll.onclick = () => { scope = 'all'; load(); };
  segWeek.onclick = () => { scope = 'week'; load(); };
  const sub = el('div', { className: 'dsub' });
  const body = el('div', {}, el('p', { className: 'dim', textContent: '載入中…' }));
  page.append(el('div', { className: 'dhead' }, el('div', {}, el('h1', { textContent: '儀表板', style: { margin: '0' } }), sub), el('div', { className: 'seg' }, segAll, segWeek)), body);

  const kpi = (k, v, d, to, red) => el('div', { className: 'kpi', title: '點一下前往', onclick: () => (typeof to === 'function' ? to() : go(to)) }, el('div', { className: 'k', textContent: k }), el('div', { className: 'v' + (red ? ' red' : ''), textContent: String(v) }), el('div', { className: 'd', textContent: d }));
  const card = (title, hint, ...k) => el('div', { className: 'dcard' }, el('div', { className: 'chead' }, el('h2', { textContent: title }), hint), ...k);

  function funnel(d) {
    const max = Math.max(1, ...d.jobs.map((j) => j.people));
    const legend = el('span', { className: 'lg' }, ...[['符合', C.pass], ['條件待確認', C.pending], ['未達', C.fail], ['未評分', C.unscored]].flatMap(([t, c]) => [el('i', { style: { background: c } }), t]));
    const rows = d.jobs.map((j) => {
      const seg = (n, c, t) => (n ? el('span', { style: { width: (n / max) * 100 + '%', background: c }, title: t + ' ' + n + ' 人' }) : '');
      return el('div', { className: 'frow' },
        el('div', { className: 'nm', title: j.title, textContent: j.title + (j.closed ? '（不再招募）' : '') }),
        el('div', { className: 'track', title: '符合 ' + j.pass + '、條件待確認 ' + j.pending + '、未達 ' + j.fail + (j.unscored ? '、未評分 ' + j.unscored : '') }, seg(j.pass, C.pass, '符合'), seg(j.pending, C.pending, '條件待確認'), seg(j.fail, C.fail, '未達'), seg(j.unscored, C.unscored, '未評分')),
        el('div', { className: 'num', textContent: String(j.people) }),
        el('div', { className: 'dec' }, '進面試 ', el('b', { textContent: String(j.interview) }), '　備取 ', el('b', { textContent: String(j.backup) }), '　不適合 ', el('b', { textContent: String(j.unsuitable) })));
    });
    const head = el('div', { className: 'frow h' }, el('div', { textContent: '職缺' }), el('div', { textContent: '必要條件判定（系統，人數去重）' }), el('div', { className: 'num', textContent: '人數' }), el('div', { className: 'dec', textContent: '覆核決定（人資）' }));
    const c = card('各職缺招募漏斗', legend, head, ...rows, el('div', { className: 'hint', style: { marginTop: '6px' }, textContent: '跨職缺推薦另列，不計入符合人數；點此看各職缺的判定與理由 →' }));
    c.lastChild.style.cursor = 'pointer'; c.lastChild.onclick = () => go('p4');
    return c;
  }

  function todo(d) {
    const t = d.todo;
    const row = (label, n, to, hot) => el('div', { className: 'todo', onclick: () => (typeof to === 'function' ? to() : go(to)), title: '點一下前往' }, el('span', { textContent: label }),
      n ? el('span', { className: 'pill' + (hot ? ' red' : ''), textContent: String(n) }) : el('span', { className: 'pill ok', textContent: '✓', title: '沒有待處理' }));
    return card('待辦', el('span', { className: 'hint', textContent: '目前狀態，不受期間切換影響' }),
      row('逾期：本週收件（超過 ' + d.overdueDays + ' 天、未決定且未勾已回覆）', t.overdueWeek, () => goReview('odw'), true),
      row('逾期積件：上週以前收件、仍未處理', t.overdueBacklog, () => goReview('odb'), true),
      row('尚未覆核（人資還沒標決定）', t.undecided, () => goReview('todo')),
      row('待確認的疑似重複', t.dupPending, 'p6'),
      row('無法判斷郵件（郵件匣）', t.unknownMails, 'p3'),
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
    return card('管道成效比較', el('span', { className: 'hint', textContent: '履歷封數照實計算（不去重）；少於 ' + d.minSample + ' 封標「樣本少」，不參與「品質最好」的比較；依職缺類型分組（暫定）' }), ...groups);
  }

  async function load() {
    segAll.classList.toggle('on', scope === 'all'); segWeek.classList.toggle('on', scope === 'week');
    let d;
    try { d = await (await fetch('/api/dashboard?scope=' + scope)).json(); } catch (e) { body.replaceChildren(el('p', { className: 'msg err', textContent: '讀取失敗：' + e })); return; }
    if (d.error) { body.replaceChildren(el('p', { className: 'msg err', textContent: d.error })); return; }
    sub.textContent = (scope === 'week' ? '本週 ' + d.from + ' ～ ' + d.to : '全部已匯入資料') + '　·　基準日 ' + d.asOf;
    const k = d.kpi;
    body.replaceChildren(
      el('div', { className: 'kpis' },
        kpi('投遞人數', k.people, '不重複的人；履歷信 ' + k.resumes + ' 封（同一人投多封、多個職缺都算 1 位）', 'p1'),
        kpi('符合人數', k.pass, '各職缺合計；同一人投兩職缺各計 1', 'p4'),
        kpi('尚未覆核（人資）', k.undecided, '人資還沒標決定', () => goReview('todo')),
        kpi('逾期未回覆', k.overdue, '本週收件 ' + k.overdueWeek + '、積件 ' + k.overdueBacklog + '（超過 ' + d.overdueDays + ' 天仍未處理）', () => goReview('od'), k.overdue > 0)),
      el('p', { className: 'hint', style: { margin: '0 0 12px' }, textContent: '「條件待確認」是系統的判定：履歷缺少某條必要條件的證據（例如出差、駕照要電話確認）；「尚未覆核」是人資還沒標決定（進面試／備取／不適合）。兩者不同：條件待確認的人也要人資覆核。' }),
      funnel(d), todo(d), channels(d),
      el('div', { className: 'dcard' }, el('div', { className: 'chead' }, el('h2', { textContent: '週報' }),
        el('button', { type: 'button', textContent: '前往週報 →', onclick: () => go('p5') })),
        el('div', { className: 'hint', textContent: '收信量與人數、各管道、各職缺明細、可約名單、逾期名單、給主管的信，都在「週報」分頁。' })));
    setBadges(d.scope === 'all' ? d.todo : null);
  }

  // 左側選單的數字徽章：履歷覆核＝尚未決定、無法判斷郵件＝郵件匣封數
  function setBadges(t) {
    if (!t) return;
    const put = (id, n) => { const b = document.getElementById(id); if (!b) return; b.hidden = !n; b.textContent = n > 999 ? '999+' : String(n); };
    put('nb2', t.undecided); put('nb3', t.unknownMails);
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
