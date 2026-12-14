// 「履歷修正」（郵件匣下方 #p6）：疑似重複（由您確認才合併）、已做的判定（可取消）、人工修正履歷欄位。
// 處理紀錄與修正紀錄在左側「郵件紀錄」分頁（p18，2026-12-14 依使用者要求移出；同頁可切換看「已人工轉成履歷的信」）。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const LV = { high: '高度疑似', medium: '疑似', name_only: '僅姓名相同（可能是不同人）' };
  const TH = 'background:#eef3f9;color:#222;text-align:left';
  const COLOR = { high: '#b00020', medium: '#a15c00', name_only: '#555' };

  const page = $('#p6');
  const msg = el('div', { id: 'p6msg', className: 'msg' });
  const dupBox = el('div', { id: 'p6dup' });
  const fixBox = el('div', { id: 'p6fix' });
  // 各區塊可收合（2026-12-14 依使用者要求）：收合容器只建一次，重新載入只換內容，展開狀態不會跑掉
  const fold = (id, title, body) => { const sum = el('summary', { textContent: title }); return { sum, body, box: el('details', { id, className: 'sfold mfold' }, sum, body) }; };
  const fDup = fold('fold-dup', '疑似重複', dupBox), fDone = fold('fold-done', '您已做的判定（可取消）', el('div')), fFix = fold('fold-fix', '修正履歷欄位', fixBox);
  page.append(el('h2', { textContent: '履歷修正' }), msg, fDup.box, fDone.box, fFix.box);

  function say(t, ok) { msg.textContent = t; msg.className = 'msg ' + (ok ? 'ok' : 'err'); }
  // 2026-12-09 驗收第 3 項：修正區的錯誤寫在該列（欄位旁），游標移到要補的欄位；上方訊息只放成功訊息
  function rowErr(cell, text, focusEl) {
    let m = cell.querySelector(':scope > .rowmsg');
    if (!text) { if (m) m.remove(); return; }
    // 經歷列：訊息緊接在公司／職稱／起訖那一排欄位下面（不放到工作內容與說明之後，才不會被表格內捲軸擋住）
    if (!m) { m = el('div', { className: 'msg err rowmsg', style: 'flex-basis:100%' }); const bar = cell.querySelector(':scope > .bar'); if (bar) bar.after(m); else cell.append(m); }
    m.textContent = text;
    say('', true);
    if (focusEl) { focusEl.focus(); focusEl.scrollIntoView({ block: 'nearest' }); if (window.toast) window.toast(text, false); } // 按儲存時才跳提示；輸入中的即時檢查只寫在欄位旁
  }
  async function post(url, body, where) {
    const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok && where) rowErr(where.cell, j.error, where.focus);
    else say(j.ok ? j.message : j.error, !!j.ok);
    if (j.ok && j.rebuilt) refreshOthers();
    return j;
  }
  // 起訖檢查（與後端 dupes.ts 的 expRangeError 同一規則）：結束早於起始就不能存；「仍在職」照常可用；只寫年份時只比年份
  const YM = /^(\d{4})(?:\s*[-/.年]\s*(\d{1,2})\s*月?)?$/, NOW = /^(仍在職|至今|迄今|在職中|present|now)$/i;
  function rangeErr(s, e) {
    s = (s || '').trim(); e = (e || '').trim();
    if (!s || !e || NOW.test(e)) return '';
    const a = YM.exec(s), b = YM.exec(e);
    if (!a || !b) return '';
    const sy = +a[1], ey = +b[1], sm = a[2] ? +a[2] : 0, em = b[2] ? +b[2] : 0;
    return ey < sy || (ey === sy && sm && em && em < sm) ? '結束年月（' + e + '）早於起始年月（' + s + '），不能儲存；還在職請寫「仍在職」' : '';
  }
  // 輸入起訖時立即提示（存檔時還會再檢查一次）
  function watchRange(parts, cell) {
    const chk = () => { const t = rangeErr(parts.start.value, parts.end.value); parts.end.style.borderColor = t ? '#b00020' : ''; rowErr(cell, t); };
    parts.start.addEventListener('input', chk); parts.end.addEventListener('input', chk);
  }
  // 合併、取消、修正後候選人已重算：其他分頁跟著更新，不必重新整理瀏覽器（#40）
  async function refreshOthers() {
    try { if (window.refreshAfterRules) await window.refreshAfterRules(); } catch (e) { /* 其他分頁更新失敗不影響這裡 */ }
    if (window.markSearchStale) window.markSearchStale();
  }

  function side(s) { return [s.name, window.jobName(s.jobCode), s.channel, s.receivedAt.slice(0, 16).replace('T', ' '), s.email || '—', s.phone || '—', s.residence || '—', s.education || '—', s.latestExp || '—']; }
  const ROWS = ['姓名', '應徵職缺', '管道', '投遞時間', 'Email', '電話', '居住地', '學歷', '最近經歷'];

  function card(sg) {
    const a = side(sg.a), b = side(sg.b);
    const note = el('input', { placeholder: '備註（選填）', style: 'width:260px' });
    const tb = el('tbody', {}, ...ROWS.map((r, i) => el('tr', {}, el('th', { textContent: r, style: 'width:90px' }), el('td', { textContent: a[i], className: a[i] === b[i] ? 'ok' : '' }), el('td', { textContent: b[i], className: a[i] === b[i] ? 'ok' : '' }))));
    const act = (action, label, cls) => el('button', { textContent: label, className: cls || '', onclick: async () => { if ((await post('/api/dup-action', { action, shaA: sg.shaA, shaB: sg.shaB, note: note.value, basis: sg.basis })).ok) load(); } });
    return el('div', { className: 'filters', style: 'margin-bottom:10px' },
      el('b', { textContent: LV[sg.level], style: `color:${COLOR[sg.level]}` }), el('span', { textContent: sg.sameJob ? '　（同一職缺）' : '　（不同職缺）' }),
      el('div', { className: 'wrap', style: 'max-height:none;margin:6px 0' }, window.fxTable([12, 44, 44], tb)),
      el('div', { textContent: '相同：' + (sg.basis.join('；') || '—') }), el('div', { className: 'warn', textContent: sg.conflicts.length ? '不同：' + sg.conflicts.join('、') : '' }),
      el('div', { className: 'bar' }, note, act('same', '確認是同一人，合併', 'primary'), act('different', '不是同一人')));
  }

  async function load() {
    const j = await (await fetch('/api/dups')).json();
    dupBox.replaceChildren();
    const main = j.suggestions.filter((x) => x.level !== 'name_only'), weak = j.suggestions.filter((x) => x.level === 'name_only');
    fDup.sum.textContent = `疑似重複：${main.length} 組`;
    main.forEach((x) => dupBox.append(card(x)));
    dupBox.append(el('details', {}, el('summary', { textContent: `僅姓名相同、其他都不同：${weak.length} 組（多半是不同人，需要時才看）` }), ...weak.map(card)));

    fDone.body.replaceChildren(window.fit8(el('div', { className: 'wrap' }, window.fxTable([13, 25, 25, 15, 12, 10], el('thead', {}, el('tr', {}, ...['判定', '履歷 A', '履歷 B', '備註', '時間', ''].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...(j.decisions.length ? j.decisions.map((d) => el('tr', {}, el('td', { textContent: d.decision === 'same' ? '同一人（已合併）' : '不是同一人' }), el('td', { textContent: d.a }), el('td', { textContent: d.b }), el('td', { textContent: d.note }), el('td', { textContent: d.decidedAt }),
        el('td', { className: 'acts' }, el('button', { textContent: d.decision === 'same' ? '取消合併' : '撤銷', onclick: async () => { if ((await post('/api/dup-action', { action: 'undo', id: d.id })).ok) load(); } })))) : [el('tr', {}, el('td', { colSpan: 6, textContent: '還沒有人工判定' }))]))))));
    renderFix();
  }

  // ---------------------------------------------------------------- 人工修正
  const q = el('input', { placeholder: '姓名、電話或 Email', style: 'width:220px', onkeydown: (e) => { if (e.key === 'Enter') search(); } });
  const results = el('div');
  function renderFix() {
    fixBox.replaceChildren(
      el('div', { className: 'bar' }, q, el('button', { textContent: '搜尋', onclick: search })), results);
  }
  async function search() {
    const list = await (await fetch('/api/fix?q=' + encodeURIComponent(q.value))).json();
    results.replaceChildren(...(list.length ? list : []).map((t) => target(t)));
    if (!list.length) results.append(el('p', { className: 'dim', textContent: '找不到符合的履歷' }));
  }
  // #43（2026-12-08）可修正：基本欄位、應徵職缺、學歷、每段經歷的公司／職稱／起訖／工作性質；同一段經歷一次儲存（共用一個原因）
  const PART = { company: '公司', title: '職稱', start: '起始', end: '結束', type: '工作性質' };
  function target(t) {
    const why = (ph) => el('input', { placeholder: ph || '修正原因', style: 'width:100%' });
    const btns = (onSave, onRestore, saveLabel, restoreLabel) => el('td', { className: 'acts' }, el('button', { style: 'white-space:nowrap', textContent: saveLabel || '儲存', onclick: onSave }), onRestore ? el('button', { style: 'white-space:nowrap', textContent: restoreLabel || '還原', onclick: onRestore }) : '');
    const send = async (changes, reason, where) => { const j = await post('/api/fix', { sha: t.sha, changes, reason }, where); if (j.ok) { await load(); search(); } };
    // 有改值卻沒寫原因：在該列的原因框旁提示，游標移過去（還原不必寫原因，和後端一致）
    const needReason = (w) => { if (w.value.trim()) return false; rowErr(w.parentElement, '請寫修正原因（修正時原因必填）', w); return true; };
    const rows = t.fields.map((f) => {
      let inp;
      if (f.kind === 'job') { inp = el('select', {}, new Option('（未對應職缺）', ''), ...Object.entries(window.jobNames || {}).map(([c, n]) => new Option(n, c))); inp.value = f.value || ''; }
      else if (f.kind === 'lines') inp = el('textarea', { value: f.value, rows: 2, style: 'width:100%;box-sizing:border-box', placeholder: '每行一筆，第一行為最高學歷' });
      else inp = el('input', { value: f.value, style: 'width:100%' });
      const w = why();
      const shown = (v) => (f.kind === 'job' ? (v ? window.jobName(v) : '（未對應職缺）') : f.kind === 'lines' ? v.split('\n').join('；') : v) || '（空）';
      return el('tr', {}, el('th', { textContent: f.label, style: TH }),
        el('td', {}, inp, f.original !== null ? el('div', { className: 'warn', textContent: '系統原值：' + shown(f.original) }) : ''),
        el('td', {}, w), btns(() => { if (inp.value.trim() && needReason(w)) return; send([{ field: f.field, value: inp.value }], w.value, { cell: w.parentElement, focus: w }); }, f.original !== null ? () => send([{ field: f.field, value: '' }], w.value, { cell: w.parentElement, focus: w }) : null));
    });
    const exps = t.experiences.map((x) => {
      const ip = (v, ph, wd) => el('input', { value: v || '', placeholder: ph, title: ph, style: 'width:' + wd + 'px' });
      const parts = { company: ip(x.company, '公司', 150), title: ip(x.title, '職稱', 120), start: ip(x.start, '起始（如 2023-04）', 78), end: ip(x.end, '結束（如 2024-06 或 仍在職）', 78), type: el('select', {}, ...['正職', '兼職', '實習', '接案/自由工作'].map((v) => new Option(v, v))) };
      parts.type.value = x.type;
      if (x.added) parts.duties = el('textarea', { value: x.duties || '', rows: 3, placeholder: '工作內容（判定看這裡有沒有提到條件的關鍵字，例如 Java）', style: 'width:100%;box-sizing:border-box' });
      const cur = { company: x.company, title: x.title, start: x.start, end: x.end, type: x.type, duties: x.duties };
      const fixed = Object.keys(PART).filter((k) => x.originals && x.originals[k] !== null && x.originals[k] !== undefined);
      const w = why();
      const base = x.base || ('exp:' + x.index);
      const cell = el('td', {}, el('div', { className: 'bar', style: 'flex-wrap:wrap;gap:4px' }, parts.company, parts.title, parts.start, el('span', { textContent: '～' }), parts.end, parts.type), parts.duties || '',
        fixed.length ? el('div', { className: 'warn', textContent: '系統原值：' + fixed.map((k) => PART[k] + '「' + (x.originals[k] || '（空）') + '」').join('、') }) : '');
      watchRange(parts, cell);
      const where = { cell: w.parentElement, focus: w };
      return el('tr', {}, el('th', { textContent: '第 ' + (x.index + 1) + ' 段經歷' + (x.added ? '（人工新增）' : ''), style: TH }),
        cell,
        el('td', {}, w),
        btns(() => {
          const ch = Object.keys(parts).filter((k) => parts[k].value.trim() !== (cur[k] || '')).map((k) => ({ field: base + ':' + k, value: parts[k].value }));
          if (!ch.length) { rowErr(cell, '這段經歷沒有改任何欄位', parts.company); return; }
          const re = rangeErr(parts.start.value, parts.end.value);
          if (re) { rowErr(cell, re, parts.end); return; }
          if (needReason(w)) return;
          send(ch, w.value, where);
        }, x.added ? () => { if (confirm('刪除這段人工新增的經歷？（年資與判定會重新計算）')) send([...Object.keys(PART), 'duties'].map((k) => ({ field: base + ':' + k, value: '' })), w.value, where); }
          : fixed.length ? () => send(fixed.map((k) => ({ field: base + ':' + k, value: '' })), w.value, where) : null, '', x.added ? '刪除這段' : ''));
    });
    // F1（2026-12-08）新增一段經歷：系統沒解析出逐段經歷（例如經歷是敘述文字、年資顯示「待確認」）時由人資補上；儲存後年資、判定與排序重新計算
    const addRow = (() => {
      const ip = (ph, wd) => el('input', { placeholder: ph, title: ph, style: 'width:' + wd + 'px' });
      const parts = { company: ip('公司', 150), title: ip('職稱', 120), start: ip('起始（如 2024-02）', 78), end: ip('結束（如 2026-09 或 仍在職）', 78), type: el('select', {}, ...['正職', '兼職', '實習', '接案/自由工作'].map((v) => new Option(v, v))),
        duties: el('textarea', { value: t.experiences.length ? '' : (t.freeText || ''), rows: 3, placeholder: '工作內容（判定看這裡有沒有提到條件的關鍵字，例如 Java）', style: 'width:100%;box-sizing:border-box' }) };
      const w = why();
      const cell = el('td', {}, el('div', { className: 'bar', style: 'flex-wrap:wrap;gap:4px' }, parts.company, parts.title, parts.start, el('span', { textContent: '～' }), parts.end, parts.type), parts.duties);
      // AI 輔助（2026-12-14）：把經歷敘述整理成逐段，點「填入這一段」帶到上面的欄位；仍要填理由、按「新增」才存
      const aiOut = el('div');
      cell.append(window.aiBtn('experience-split', 'AI 整理成逐段', async (bt) => {
        const x = await window.aiCall('experience-split', { text: parts.duties.value || t.freeText || '' }, bt);
        if (!x.ok) return;
        const list = x.result.experiences || [];
        aiOut.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 整理出 ' + list.length + ' 段經歷（請逐段核對原文；一次新增一段）'),
          ...list.map((e) => el('div', { className: 'bar', style: 'margin:3px 0' }, el('span', { textContent: [e.company, e.title].filter(Boolean).join('／') + '（' + (e.start || '起始不明') + '～' + (e.end || '結束不明') + (e.type ? '，' + e.type : '') + '）' }),
            el('button', { type: 'button', textContent: '填入這一段', onclick: () => {
              parts.company.value = e.company || ''; parts.title.value = e.title || ''; parts.start.value = e.start || ''; parts.end.value = e.end || '';
              parts.type.value = e.type === '接案' || e.type === '自由工作' ? '接案/自由工作' : (e.type || '正職'); parts.duties.value = e.duties || '';
              parts.start.dispatchEvent(new Event('input'));
            } })))));
      }), aiOut);
      watchRange(parts, cell);
      return el('tr', {}, el('th', { textContent: '＋ 新增一段經歷', style: TH }),
        cell,
        el('td', {}, w),
        btns(() => {
          const ch = Object.keys(parts).map((k) => ({ field: 'newexp:' + (t.nextNew || 0) + ':' + k, value: parts[k].value.trim() })).filter((c) => c.value);
          if (!parts.company.value.trim() && !parts.title.value.trim()) { rowErr(cell, '請至少填公司或職稱', parts.company); return; }
          if (!parts.start.value.trim()) { rowErr(cell, '請填起始年月（如 2024-02，只知道年份可寫 2024）', parts.start); return; }
          const re = rangeErr(parts.start.value, parts.end.value);
          if (re) { rowErr(cell, re, parts.end); return; }
          rowErr(cell, '');
          if (needReason(w)) return;
          send(ch, w.value, { cell: w.parentElement, focus: w });
        }, null, '新增'));
    })();
    // #44（2026-12-08）系統認成履歷、其實不是（例如廣告）：填理由退回「無法判斷郵件」，可在郵件匣「改回履歷」
    let back;
    if (t.manual) back = el('p', { className: 'dim', textContent: '這封是人工轉入的履歷；要改回無法判斷郵件，請到「郵件紀錄」的「已人工轉成履歷的信」按「改回」。' });
    else {
      const w = el('input', { placeholder: '理由（必填，例如：這封是廣告，不是履歷）', style: 'width:320px' });
      back = el('div', { className: 'bar', style: 'flex-wrap:wrap' }, el('b', { textContent: '這封不是履歷？' }), w, el('button', { textContent: '退回無法判斷郵件', onclick: async () => {
        if (!w.value.trim()) { rowErr(back, '請填理由（為什麼這封不是履歷）', w); return; }
        rowErr(back, '');
        if (!confirm('把「' + t.name + '」這封信退回「無法判斷郵件」？\n退回後不再列為履歷（覆核紀錄會保留），可在郵件匣按「改回履歷」。')) return;
        const j = await post('/api/resume-return', { sha256: t.sha, reason: w.value }, { cell: back, focus: w });
        if (j.ok) { await load(); search(); }
      } }));
    }
    return el('details', { className: 'filters', style: 'margin-bottom:8px' }, el('summary', { textContent: t.name + '｜' + window.jobName(t.jobCode) + '｜' + t.channel + '｜' + t.receivedAt.slice(0, 16).replace('T', ' ') }),
      window.fit8(el('div', { className: 'wrap' }, window.fxTable([14, 54, 22, 10], el('tbody', {}, ...rows,
        el('tr', {}, el('th', { colSpan: 4, textContent: '每段經歷：公司、職稱、起訖（年月）、工作性質（只有「正職」才計入正職年資；改了起訖會重算月數）', style: TH })), ...exps, addRow)))), back);
  }

  // ---------------------------------------------------------------- 郵件紀錄分頁（p18）：上方按鈕切換顯示哪一張表（已人工轉成履歷的信由 mails.js 畫）
  const logPage = $('#p18log');
  let shown = 'p11';
  window.showLog = (name) => {
    shown = name;
    for (const b of document.querySelectorAll('#logsw button')) { b.classList.toggle('primary', b.dataset.log === name); b.setAttribute('aria-pressed', String(b.dataset.log === name)); }
    $('#p11').hidden = name !== 'p11';
    for (const x of logPage.children) x.hidden = x.dataset.log !== name;
  };
  for (const b of document.querySelectorAll('#logsw button')) b.onclick = () => window.showLog(b.dataset.log);
  const logTable = (title, widths, heads, rows, empty) => [el('h2', { textContent: title }),
    window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, ...heads.map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...(rows.length ? rows.map((r) => el('tr', {}, ...r.map((v) => el('td', {}, el('div', { className: 'clamp3', textContent: v, title: v }))))) : [el('tr', {}, el('td', { colSpan: heads.length, textContent: empty }))])))))];
  async function loadLogs() {
    const j = await (await fetch('/api/dups')).json();
    logPage.replaceChildren(
      el('div', {}, ...logTable('處理紀錄（合併、取消、判定、撤銷）', [16, 14, 25, 25, 20], ['時間', '動作', '履歷 A', '履歷 B', '備註'],
        j.log.map((l) => [l.at, l.label, l.a, l.b, l.note || '']), '目前沒有處理紀錄')),
      el('div', {}, ...logTable('修正紀錄（修改前後的值與原因）', [16, 12, 14, 20, 20, 18], ['時間', '姓名', '欄位', '修改前', '修改後', '原因'],
        j.fixLog.map((l) => [l.at, l.name, l.field, l.oldValue, l.newValue, l.reason]), '目前沒有修正紀錄')));
    logPage.children[0].dataset.log = 'dup';
    logPage.children[1].dataset.log = 'fix';
    window.showLog(shown);
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p6 = load;
  window.pageHooks.p18 = loadLogs;
})();
