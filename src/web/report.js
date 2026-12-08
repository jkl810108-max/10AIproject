// 「週報」分頁（專員版）：給主管的信草稿、總覽、各管道品質、各職缺狀況（含可約名單）、逾期名單、非履歷信件。
// 主管版（只有彙總數字、沒有姓名）用「下載主管版 HTML」取得。系統不會寄信。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const pct = (x) => (x === null || x === undefined ? '—' : Math.round(x * 100) + '%');
  // widths：各欄寬度（%），固定欄寬讓標題列不會隨內容改變
  const table = (heads, widths, rows) => window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, ...heads.map((h) => el('th', { textContent: h })))),
    el('tbody', {}, ...(rows.length ? rows : [[el('td', { colSpan: heads.length, textContent: '沒有資料' })]]).map((r) => el('tr', {}, ...r.map((c) => (c instanceof Node ? c : el('td', { textContent: String(c) })))))))));

  const page = $('#p5');
  const body = el('div', { id: 'p5body' });
  const metric = el('select', { id: 'rpm', onchange: load }, new Option('符合率（符合封數 ÷ 履歷封數）', 'pass_rate'), new Option('符合＋條件待確認率', 'pass_pending_rate'), new Option('符合封數', 'pass_count'));
  const sample = el('input', { id: 'rps', type: 'number', min: 0, max: 1000, value: 5, style: 'width:60px', onchange: load });
  const od = el('input', { id: 'rpo', type: 'number', min: 0, max: 60, value: 3, style: 'width:60px', onchange: load });
  const asOf = el('input', { id: 'rpa', type: 'date', style: 'width:150px', onchange: load });
  const dl = el('a', { id: 'rpdl', textContent: '下載給主管的 HTML（只有彙總數字，沒有姓名）', download: '招募週報.html', target: '_blank' });
  page.append(el('h1', { textContent: '週報' }),
    el('div', { className: 'bar' }, el('label', {}, '統計截止日 ', asOf), el('label', {}, '管道品質指標 ', metric), el('label', {}, '樣本少於 ', sample, ' 封不參與「最好」'), el('label', {}, '逾期天數 ', od), dl), body);

  // 指標、樣本數、逾期天數預設讀「人資規則選項」存的設定（第一次載入不帶參數，再把回傳值填進輸入框）；這裡改只是暫時查看，不存檔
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
    const L = r.labels || { week: '前 7 天', group: '依職缺類型分開比較', available: '符合', dayUnit: '天' };
    body.append(el('p', { className: 'msg', textContent: `統計期間 ${r.weekStart} ～ ${r.weekEnd}（統計截止日 ${r.asOf} 的${L.week}；依原始投遞時間，轉寄信不用轉寄時間）　製表日 ${r.generatedAt}` }));

    body.append(el('h2', { textContent: '給主管的信（草稿，3–5 行；系統不會寄信，請您確認後自行寄出）' }));
    const ta = el('textarea', { value: r.mailDraft, readOnly: true, style: 'width:100%;height:230px' });
    body.append(ta, el('button', { textContent: '複製信件草稿', onclick: async () => { try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); } } }));

    body.append(el('div', { className: 'filters', style: 'margin-top:10px' }, el('b', { textContent: '目前採用的暫定定義（可在上方調整）：' }), el('ul', {}, ...r.provisional.map((t) => el('li', { textContent: t })))));

    const o = r.overview;
    body.append(el('h2', { textContent: '一、收信量與人數' }), table(['項目', '數量', '說明'], [25, 12, 63], [
      ['收到信件', o.mails, '上週招募信箱全部信件'], ['履歷投遞（封）', o.resumes, '每次投遞都計，管道效果以此為準'],
      ['應徵者（人）', o.people, `同一人算 1 人；少計 ${o.mergedExtra} 封重複投遞`], ['非履歷信件', o.nonResume, '不計入候選人，列在下方'], ['同事轉寄還原', o.forwarded, '投遞時間已還原為原投遞時間'],
      ['逾期未處理（本週收件）', o.overdueWeek, '本週收件、超過 ' + r.overdueDays + ' ' + L.dayUnit + '未處理'], ['逾期積件（上週以前收件）', o.overdueBacklog, '截至統計截止日仍未處理（上週以前收件）']]));

    // 管道品質預設依職缺類型（全職／兼職）分開比較：條件不同的職缺不放在一起排名（分組方式可在「人資規則選項」改）
    body.append(el('h2', { textContent: '二、各管道（收信封數照實計算，不去重；' + L.group + '）' }));
    for (const g of r.channelGroups || []) {
      body.append(el('h3', { textContent: g.type + '職缺（' + g.jobs.join('、') + '）' }), el('p', { className: 'msg', textContent: g.note }),
        table(['管道', '履歷封數', '符合', '條件待確認', '未達', r.metricLabel, '主要職缺', '備註'], [12, 9, 7, 10, 7, 23, 18, 14],
          g.channels.map((c) => [c.name, c.resumes, c.pass, c.pending, c.fail, r.metric === 'pass_count' ? c.pass + ' 封' : pct(r.metric === 'pass_pending_rate' ? c.passPendingRate : c.passRate),
            c.jobs.slice(0, 2).map(([j, n]) => j + '×' + n).join('、'), (g.best && g.best.name === c.name ? (L.group === '依職缺類型分開比較' ? '★ 同類型中品質最好　' : '★ 同組中品質最好　') : '') + (c.small ? '樣本少（<' + r.minSample + ' 封）' : '')])));
    }

    body.append(el('h2', { textContent: '三、各職缺（人數去重；跨職缺推薦另列，不計入該職缺符合人數）' }), table(['職缺', '應徵', L.available + '（可約）', '條件待確認', '未達', '推薦自其他職缺', '進面試', '備取', '不適合', '逾期未處理'], [23.5, 6, 11, 9.5, 6, 13, 7.5, 6, 7.5, 10],
      r.jobs.map((j) => [(r.scarcest && r.scarcest.code === j.code ? '⚠ 最缺人　' : '') + j.title, j.people, j.pass, j.pending, j.fail, j.recommendedIn, j.interview, j.backup, j.unsuitable, j.overdue])));
    body.append(el('h3', { textContent: '可約名單與推薦名單' + (r.jobs.some((j) => (j.failNames || []).length) ? '、未達名單' : '') + '（含姓名，只給您看）' }));
    for (const j of r.jobs) {
      if (!j.passNames.length && !j.recommendedList.length && !(j.failNames || []).length) continue;
      body.append(el('div', { className: 'm' }, el('b', { textContent: j.title + '　' }),
        el('span', { textContent: L.available + '：' + (j.passNames.join('、') || '無') }),
        j.failNames && j.failNames.length ? el('span', { textContent: '　｜　未達：' + j.failNames.join('、') }) : '',
        j.recommendedList.length ? el('span', { textContent: '　｜　推薦自其他職缺：' + j.recommendedList.map((x) => x.name + '（原應徵 ' + x.from + '）').join('、') }) : ''));
    }

    body.append(el('h2', { textContent: `四、時效：截至 ${r.asOf} 收到超過 ${r.overdueDays} ${L.dayUnit}尚未處理（${r.overdue.length} 筆：本週收件 ${o.overdueWeek}、上週以前的積件 ${o.overdueBacklog}；含姓名，只給您看）` }),
      table(['姓名', '職缺', '判定', '投遞時間', '收件週', '已過天數'], [12, 27, 13, 20, 17, 11], r.overdue.map((x) => [x.name, jn(x.jobCode), x.status === 'pass' ? '符合' : x.status === 'pending' ? '條件待確認' : x.status === 'fail' ? '未達' : x.status, x.received, x.week === 'week' ? '本週' : '上週以前（積件）', x.days])));

    body.append(el('h2', { textContent: '五、非履歷信件（不計入統計，但要讓您知道）' }), table(['類型', '說明', '寄件者', '日期'], [14, 54, 20, 12], r.notices.map((n) => [n.type === 'job_expiry_reminder' ? '職缺到期提醒' : n.type === 'candidate_inquiry' ? '應徵者詢問' : '無法判斷', n.summary, n.sender, n.date])));
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p5 = load;
})();
