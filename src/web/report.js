// 「週報」分頁（專員版）：給主管的信草稿、總覽、各管道品質、各職缺狀況（可約名單已依使用者要求移除，2026-12-11）、逾期名單、非履歷信件。
// 主管版（只有彙總數字、沒有姓名）用「下載主管版 HTML」取得。系統不會寄信。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 100) + '%');
  // widths：各欄寬度（%），固定欄寬讓標題列不會隨內容改變
  // 圖（2026-12-16 依使用者要求）：與「下載HTML」主管版同一份，由後端 reportCharts() 產生（已跳脫、只有彙總數字），放在表格上方
  const chart = (html) => { const d = el('div'); d.innerHTML = html || ''; return d.firstElementChild || d; };
  const chartCss = (css) => { if (css && !document.getElementById('rpchartcss')) document.head.append(el('style', { id: 'rpchartcss', textContent: css })); };
  const table = (heads, widths, rows) => window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { textContent: h })))),
    el('tbody', {}, ...(rows.length ? rows : [[el('td', { colSpan: heads.length, textContent: '沒有資料' })]]).map((r) => el('tr', {}, ...r.map((c) => (c instanceof Node ? c : el('td', { textContent: String(c) })))))))));

  // 版面（2026-12-16 依使用者要求）：各段用底線子分頁切換；一～三的圖與表內容相同，再用一層底線子分頁切換「圖形／表格」（預設圖形）
  const SECS = [['mail', '給主管的信'], ['s1', '一、收信量與人數'], ['s2', '二、各管道'], ['s3', '三、各職缺'], ['s4', '四、時效'], ['s5', '五、非履歷信件']];
  let sec = 'mail', view = 'chart';
  const subtabs = (items, cur, pick) => el('div', { className: 'bar subtabs' }, ...items.map(([k, t]) => { const b = el('button', { type: 'button', textContent: t, className: k === cur ? 'primary' : '', onclick: () => pick(k) }); b.setAttribute('aria-pressed', String(k === cur)); return b; }));
  // 給主管的信：與履歷覆核相同的寄信方式——開本機郵件程式帶入主旨，內文複製到剪貼簿再貼上（系統不寄信）
  const NL = String.fromCharCode(10);
  function splitMail(text) {
    const lines = text.split(NL); let subject = '', to = '';
    const body = lines.filter((l) => { if (/^【草稿/.test(l)) return false; const m = /^主旨[:：]\s*(.*)$/.exec(l); if (m) { subject = m[1].trim(); return false; } const t = /^收件人[:：]\s*(.*)$/.exec(l); if (t) { to = /@/.test(t[1]) ? t[1].trim() : ''; return false; } return true; }).join(NL).replace(/^\s+/, '').replace(/\s+$/, '');
    return { to, subject, body };
  }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* 改用舊方法 */ }
    const ta = el('textarea', { value: t, style: 'position:fixed;left:-9999px' }); document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; } ta.remove(); return ok;
  }
  function mailBox(text) {
    const x = splitMail(text);
    const cp = el('button', { textContent: '複製草稿', onclick: async () => { const ok = await copyText(text); window.toast(ok ? '已複製草稿（請到信箱貼上並自行寄出）' : '無法自動複製，請手動選取文字複製', ok); } });
    const send = el('button', { textContent: '寄信', title: '開啟這台電腦的郵件程式並帶入主旨；內文會先複製，請在內文按 Ctrl+V 貼上。系統不會寄信', onclick: async () => {
      const ok = await copyText(x.body.replace(/\r?\n/g, String.fromCharCode(13, 10)));
      const a = el('a', { href: 'mailto:' + encodeURIComponent(x.to) + '?subject=' + encodeURIComponent(x.subject) }); document.body.append(a); a.click(); a.remove();
      window.toast(ok ? '信件內文已複製：請在郵件程式填收件人，並在內文按 Ctrl+V 貼上' : '無法自動複製內文，請按「複製草稿」後貼上', ok);
    } });
    return el('div', {}, el('div', { className: 'bar' }, cp, send), el('div', { className: 'draft', textContent: text }));
  }

  const page = $('#p5');
  const body = el('div', { id: 'p5body' });
  const metric = el('select', { id: 'rpm', onchange: load }, new Option('符合率（符合封數 ÷ 履歷封數）', 'pass_rate'), new Option('符合＋條件待確認率', 'pass_pending_rate'), new Option('符合封數', 'pass_count'));
  const sample = el('input', { id: 'rps', type: 'number', min: 0, max: 1000, value: 5, style: 'width:60px', onchange: load });
  const od = el('input', { id: 'rpo', type: 'number', min: 0, max: 60, value: 3, style: 'width:60px', onchange: load });
  const asOf = el('input', { id: 'rpa', type: 'date', style: 'width:150px', onchange: load });
  const dl = el('a', { id: 'rpdl', textContent: '下載HTML', download: '招募週報.html', target: '_blank' });
  page.append(el('h1', { textContent: '週報' }),
    el('div', { className: 'bar' }, el('label', {}, '統計截止日 ', asOf), el('label', {}, '管道品質指標 ', metric), el('label', {}, '樣本少於 ', sample, ' 封不參與「最好」'), el('label', {}, '逾期天數 ', od), dl), body);

  // 指標、樣本數、逾期天數預設讀「規則設定」存的設定（第一次載入不帶參數，再把回傳值填進輸入框）；這裡改只是暫時查看，不存檔
  let inited = false;
  window.resetReportDefaults = () => { inited = false; };
  // 系統頁改了基準日：統計截止日改回跟著新的基準日（2026-12-08 修正：原本停在第一次開啟時的日期）
  window.resetReportAsOf = () => { asOf.value = ''; };
  const qs = () => (inited ? `metric=${metric.value}&minSample=${sample.value || 0}&overdueDays=${od.value || 0}` : '') + (asOf.value ? (inited ? '&' : '') + 'asOf=' + asOf.value : '');

  async function load() {
    const r = await (await fetch('/api/report?' + qs())).json();
    const jn = (c) => ((r.jobLegend || []).find((j) => j.code === c) || {}).title || c || '未對應職缺'; // 畫面只顯示職缺名稱，代碼只在系統內部用
    dl.href = '/report-manager.html?' + qs();
    body.replaceChildren();
    if (r.error) { body.append(el('p', { className: 'err', textContent: r.error })); return; }
    if (!asOf.value) asOf.value = r.asOf; // 預設＝設定的基準日
    if (!inited) { metric.value = r.metric; sample.value = r.minSample; od.value = r.overdueDays; inited = true; dl.href = '/report-manager.html?' + qs(); }
    chartCss(r.chartCss);
    const C = r.charts || { overview: '', channels: [], jobs: '' };
    const L = r.labels || { week: '前 7 天', group: '依職缺類型分開比較', available: '符合', dayUnit: '天' };
    body.append(el('p', { className: 'msg', textContent: `統計期間 ${r.weekStart} ～ ${r.weekEnd}（統計截止日 ${r.asOf} 的${L.week}；依原始投遞時間，轉寄信不用轉寄時間）　製表日 ${r.generatedAt}` }));

    const panes = {};
    const draw = () => {
      for (const [k] of SECS) if (panes[k]) panes[k].hidden = k !== sec;
      body.querySelectorAll('.rpview').forEach((v) => { v.hidden = v.dataset.v !== view; });
      body.querySelectorAll('.rpsub').forEach((bar) => bar.replaceWith(viewBar()));
      top.replaceWith(top = subtabs(SECS, sec, (k) => { sec = k; draw(); }));
    };
    const viewBar = () => { const b = subtabs([['chart', '圖形'], ['table', '表格']], view, (k) => { view = k; draw(); }); b.classList.add('rpsub'); return b; };
    const pane = (k, ...kids) => { panes[k] = el('div', {}, ...kids); body.append(panes[k]); };
    const both = (c, t) => [el('div', { className: 'rpview' }, c), el('div', { className: 'rpview' }, t)];
    const cv = (c, t) => { const [a, b] = both(c, t); a.dataset.v = 'chart'; b.dataset.v = 'table'; return [a, b]; };
    let top = el('div');
    body.append(top);
    pane('mail', el('h2', { textContent: '給主管的信（草稿；系統不會寄信，請您確認後自行寄出）' }), mailBox(r.mailDraft));


    const o = r.overview;
    pane('s1', el('h2', { textContent: '一、收信量與人數' }), viewBar(), ...cv(chart(C.overview), table(['項目', '數量', '說明'], [25, 12, 63], [
      ['收到信件', o.mails, '上週招募信箱全部信件'], ['履歷投遞（封）', o.resumes, '每次投遞都計，管道效果以此為準'],
      ['應徵者（人）', o.people, `同一人算 1 人；少計 ${o.mergedExtra} 封重複投遞`], ['非履歷信件', o.nonResume, '不計入候選人，列在下方'], ['同事轉寄還原', o.forwarded, '投遞時間已還原為原投遞時間'],
      ['逾期未處理（本週收件）', o.overdueWeek, '本週收件、超過 ' + r.overdueDays + ' ' + L.dayUnit + '未處理'], ['逾期積件（上週以前收件）', o.overdueBacklog, '截至統計截止日仍未處理（上週以前收件）']])));

    // 管道品質預設依職缺類型（全職／兼職）分開比較：條件不同的職缺不放在一起排名（分組方式可在「規則設定」改）
    const s2c = [], s2t = [];
    for (const [gi, g] of (r.channelGroups || []).entries()) {
      const h = () => [el('h3', { textContent: g.type === '未對應職缺' ? g.type : g.type + '職缺（' + g.jobs.join('、') + '）' }), el('p', { className: 'msg', textContent: g.note })];
      s2c.push(...h(), chart(C.channels[gi]));
      s2t.push(...h(),
        table(['管道', '履歷封數', '符合', '條件待確認', '未達', r.metricLabel, '主要職缺', '備註'], [12, 9, 7, 10, 7, 23, 18, 14],
          g.channels.map((c) => [c.name, c.resumes, c.pass, c.pending, c.fail, r.metric === 'pass_count' ? c.pass + ' 封' : pct(r.metric === 'pass_pending_rate' ? c.passPendingRate : c.passRate),
            c.jobs.slice(0, 2).map(([j, n]) => j + '×' + n).join('、'), (g.best && g.best.name === c.name ? (L.group === '依職缺類型分開比較' ? '★ 同類型中品質最好　' : '★ 同組中品質最好　') : '') + (c.small ? '樣本少（<' + r.minSample + ' 封）' : '')])));
    }
    pane('s2', el('h2', { textContent: '二、各管道（收信封數照實計算，不去重；' + L.group + '）' }), viewBar(), ...cv(el('div', {}, ...s2c), el('div', {}, ...s2t)));

    pane('s3', el('h2', { textContent: '三、各職缺（人數去重；跨職缺推薦另列，不計入該職缺符合人數）' }), viewBar(), ...cv(chart(C.jobs), table(['職缺', '應徵', L.available + '（可約）', '條件待確認', '未達', '推薦自其他職缺', '面試', '備取', '不適合', '逾期未處理'], [23.5, 6, 11, 9.5, 6, 13, 7.5, 6, 7.5, 10],
      r.jobs.map((j) => [(r.scarcest && r.scarcest.code === j.code ? '⚠ 最缺人　' : '') + j.title, j.people, j.pass, j.pending, j.fail, j.recommendedIn, j.interview, j.backup, j.unsuitable, j.overdue]))));

    pane('s4', el('h2', { textContent: `四、時效：截至 ${r.asOf} 收到超過 ${r.overdueDays} ${L.dayUnit}尚未處理（${r.overdue.length} 筆：本週收件 ${o.overdueWeek}、上週以前的積件 ${o.overdueBacklog}；含姓名，只給您看）` }),
      table(['姓名', '職缺', '判定', '投遞時間', '收件週', '已過天數'], [12, 27, 13, 20, 17, 11], r.overdue.map((x) => [x.name, jn(x.jobCode), x.status === 'pass' ? '符合' : x.status === 'pending' ? '條件待確認' : x.status === 'fail' ? '未達' : x.status, x.received, x.week === 'week' ? '本週' : '上週以前（積件）', x.days])));

    pane('s5', el('h2', { textContent: '五、非履歷信件' }), table(['類型', '說明', '寄件者', '日期'], [14, 54, 20, 12], r.notices.map((n) => [n.type === 'job_expiry_reminder' ? '職缺到期提醒' : n.type === 'candidate_inquiry' ? '應徵者詢問' : '無法判斷', n.summary, n.sender, n.date])));
    draw();
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p5 = load;
})();
