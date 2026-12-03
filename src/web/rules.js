// 「評分條件設定」分頁：在網頁上調整各職缺的必要條件與加分條件。
// 先「試算」看各職缺人數怎麼變，再填原因「儲存」；儲存後判定立即重算，人工覆核不受影響；舊版自動備份、可還原。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const MUST_LABEL = { years: '相關正職年資至少幾年', keyword: '履歷有寫到關鍵字', license: '證照／駕照', schedule: '可排班時數（C 打工平台篩選題）', manual: '一律待確認，需電話詢問' };
  const BONUS_LABEL = { keyword: '履歷有寫到關鍵字', toeic: '多益分數', weekday_daytime: '平日白天可排班（篩選題）' };
  const page = $('#p8');
  let meta = null, orig = null, cur = null, job = 'J01';

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const dirty = () => JSON.stringify(orig) !== JSON.stringify(cur);
  const jobDirty = (c) => JSON.stringify(orig[c]) !== JSON.stringify(cur[c]);
  // 關鍵字組 ⇄ 文字：每一行是一組，同一行的詞用「、」「|」「,」隔開
  const g2t = (g) => (g || []).map((x) => x.join('、')).join('\n');
  const t2g = (t) => t.split('\n').map((l) => l.split(/[、|,，]/).map((w) => w.trim()).filter(Boolean)).filter((x) => x.length);
  const w2t = (w) => (w || []).join('、');
  const t2w = (t) => t.split(/[、|,，\n]/).map((x) => x.trim()).filter(Boolean);

  const jobSel = el('select', { onchange: () => { job = jobSel.value; renderJob(); } });
  const body = el('div');
  const reason = el('input', { placeholder: '例如：主管表示 Docker／K8s 只是寫好看的，不列加分', style: 'width:100%;box-sizing:border-box' });
  const msg = el('div', { className: 'msg' });
  const result = el('div');
  const hist = el('div');
  const ver = el('span');

  page.append(el('h1', { textContent: '評分條件設定（各職缺的必要條件與加分條件）' }),
    el('p', { className: 'msg', textContent: '必要條件決定「符合／待確認／未達」；加分條件每條 1 分，只用來排序。改完先按「試算」看各職缺人數怎麼變，確定後填寫原因再按「儲存並重新判定」。儲存後「判定結果」立即更新，人工覆核的決定、理由、備註不受影響；舊版會自動備份，可在最下方「修改紀錄」還原。所有條件皆為暫定。' }),
    el('div', { className: 'filters' }, el('div', { className: 'bar' }, el('label', {}, '職缺 ', jobSel), ver,
      el('span', { className: 'msg', textContent: '關鍵字的寫法：每一行是一組，同一行的詞用「、」隔開，命中任一個就算；有多行時每一行都要命中。英文要完整單字相符，全形半形、大小寫視為相同，並套用同義詞表。' }))),
    body,
    el('fieldset', { className: 'ops' }, el('legend', { textContent: '儲存' }),
      el('label', {}, '修改原因（必填，會留在修改紀錄）', reason),
      el('div', { className: 'bar' }, el('button', { textContent: '試算（不儲存）', onclick: preview }), el('button', { className: 'primary', textContent: '儲存並重新判定', onclick: save }), el('button', { textContent: '放棄所有修改', onclick: discard })),
      msg, result),
    el('h2', { textContent: '修改紀錄' }), hist);

  window.addEventListener('beforeunload', (e) => { if (cur && dirty()) { e.preventDefault(); e.returnValue = ''; } });

  async function load(force) {
    if (meta && !force) return;
    if (cur && dirty() && !force) return;
    meta = await (await fetch('/api/rules')).json();
    orig = clone(meta.rules); cur = clone(meta.rules);
    renderAll();
  }
  function renderAll() {
    ver.textContent = '目前第 ' + meta.version + ' 版（暫定）';
    renderJobSel(); renderJob(); renderHistory();
  }
  function renderJobSel() {
    jobSel.textContent = '';
    meta.jobs.forEach((j) => jobSel.add(new Option(j.code + ' ' + j.title + (cur[j.code].closed ? '［已關閉］' : '') + (jobDirty(j.code) ? '（已修改，未儲存）' : ''), j.code)));
    jobSel.value = job;
  }
  const changed = () => { renderJobSel(); result.textContent = ''; };

  function numIn(obj, key, attrs) {
    return el('input', Object.assign({ type: 'number', value: obj[key] ?? '', style: 'width:70px', oninput: (e) => { obj[key] = e.target.value === '' ? undefined : Number(e.target.value); changed(); } }, attrs || {}));
  }
  function groupsIn(obj, key, rows, ph) {
    return el('textarea', { value: g2t(obj[key]), rows: rows || 2, placeholder: ph || '', style: 'width:100%;box-sizing:border-box;font:inherit', oninput: (e) => { obj[key] = t2g(e.target.value); changed(); } });
  }
  function wordsIn(obj, key, ph) {
    return el('input', { value: w2t(obj[key]), placeholder: ph || '', style: 'width:100%;box-sizing:border-box', oninput: (e) => { obj[key] = t2w(e.target.value); changed(); } });
  }
  const row = (label, ...k) => el('div', { style: 'display:grid;grid-template-columns:170px 1fr;gap:8px;align-items:start;margin:4px 0' }, el('span', { className: 'dim', textContent: label }), el('div', {}, ...k));

  function fields(r, kind) {
    if (kind === 'must') {
      if (r.type === 'years') return [row('至少幾年', numIn(r, 'minYears', { min: 0.5, step: 0.5 }), ' 年（只算正職；工作性質未註明的列為待確認）'), row('相關經驗的關鍵字', groupsIn(r, 'groups', 2, '例如：Java')), row('含這些字的經歷不列計', wordsIn(r, 'exclude', '例如：門市、個人保險（可留白）'))];
      if (r.type === 'keyword' || r.type === 'license') return [row('關鍵字', groupsIn(r, 'groups', 2))];
      if (r.type === 'schedule') return [row('時數', '每週至少 ', numIn(r, 'minWeeklyHours', { min: 1 }), ' 小時，每次至少 ', numIn(r, 'minSessionHours', { min: 1 }), ' 小時'), row('沒回答時要問的問題', el('input', { value: r.question || '', style: 'width:100%;box-sizing:border-box', oninput: (e) => { r.question = e.target.value; changed(); } }))];
      if (r.type === 'manual') return [row('要問的問題', el('input', { value: r.question || '', style: 'width:100%;box-sizing:border-box', oninput: (e) => { r.question = e.target.value; changed(); } })), row('履歷寫到這些字時引用（不改狀態）', groupsIn(r, 'hintGroups', 1, '可留白'))];
    } else {
      if (r.type === 'keyword') return [row('關鍵字', groupsIn(r, 'groups', 2))];
      if (r.type === 'toeic') return [row('門檻', '多益至少 ', numIn(r, 'min', { min: 10, step: 5 }), ' 分')];
      if (r.type === 'weekday_daytime') return [row('說明', el('span', { className: 'dim', textContent: '依 C 打工平台篩選題答案，平日白天有可排班時段就加 1 分' }))];
    }
    return [row('', el('span', { className: 'err', textContent: '請先選擇類型' }))];
  }

  function card(list, i, kind) {
    const r = list[i];
    const LABEL = kind === 'must' ? MUST_LABEL : BONUS_LABEL;
    const type = el('select', { onchange: (e) => {
      const t = e.target.value;
      const keep = { id: r.id, label: r.label, type: t };
      if (['years', 'keyword', 'license'].includes(t) && r.groups) keep.groups = r.groups;
      if (t === 'years') { keep.minYears = r.minYears || 1; keep.exclude = []; }
      if (t === 'schedule') { keep.minWeeklyHours = 24; keep.minSessionHours = 4; keep.question = ''; }
      if (t === 'manual') keep.question = r.question || '';
      if (t === 'toeic') keep.min = 650;
      if (t === 'keyword' && !keep.groups) keep.groups = [];
      list[i] = keep; changed(); renderJob();
    } });
    if (!r.type) type.add(new Option('（請選擇）', ''));
    Object.entries(LABEL).forEach(([k, v]) => type.add(new Option(v, k)));
    type.value = r.type || '';
    const move = (d) => { const j = i + d; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; changed(); renderJob(); };
    const other = kind === 'must' ? cur[job].bonus : cur[job].must;
    const canMove = kind === 'must' ? ['years', 'keyword', 'license'].includes(r.type) : r.type === 'keyword';
    const moveTo = () => {
      if (kind === 'must' && cur[job].must.length <= 1) { alert('每個職缺至少要有一條必要條件'); return; }
      const note = kind === 'must' ? (r.type === 'years' ? '改成加分後只看履歷有沒有寫到關鍵字，不再要求年資。' : '') + '這條不再影響符合／待確認／未達，只影響排序。' : '這條會變成必要條件：履歷沒寫到的人會變成「待確認」。';
      if (!confirm('把「' + r.label + '」' + (kind === 'must' ? '改成加分條件' : '改成必要條件') + '？\n' + note)) return;
      list.splice(i, 1);
      other.push({ id: r.id, label: r.label, type: 'keyword', groups: r.groups || [] });
      changed(); renderJob();
    };
    const del = () => {
      if (kind === 'must' && list.length <= 1) { alert('每個職缺至少要有一條必要條件'); return; }
      if (!confirm('刪除「' + (r.label || '未命名') + '」？（儲存前都可以按「放棄所有修改」復原）')) return;
      list.splice(i, 1); changed(); renderJob();
    };
    return el('fieldset', { style: 'border:1px solid #d6e0ee;border-radius:6px;margin:6px 0;padding:6px 10px' },
      el('div', { className: 'bar', style: 'margin:2px 0' },
        el('b', { textContent: (i + 1) + '.' }),
        el('input', { value: r.label || '', placeholder: '條件名稱（會顯示在判定理由）', style: 'flex:1;min-width:220px', oninput: (e) => { r.label = e.target.value; changed(); } }),
        type,
        el('button', { textContent: '↑', title: '往上移', disabled: i === 0, onclick: () => move(-1) }),
        el('button', { textContent: '↓', title: '往下移', disabled: i === list.length - 1, onclick: () => move(1) }),
        el('button', { textContent: kind === 'must' ? '改成加分' : '改成必要', disabled: !canMove, title: canMove ? '' : '這個類型不能轉換', onclick: moveTo }),
        el('button', { className: 'clr', textContent: '刪除', onclick: del })),
      ...fields(r, kind));
  }

  function renderJob() {
    const d = cur[job];
    const j = meta.jobs.find((x) => x.code === job);
    const add = (kind) => {
      const list = d[kind];
      list.push(kind === 'must' ? { id: '', label: '', type: 'keyword', groups: [] } : { id: '', label: '', type: 'keyword', groups: [] });
      changed(); renderJob();
      const ins = body.querySelectorAll('.k-' + kind + ' input[placeholder^="條件名稱"]'); if (ins.length) ins[ins.length - 1].focus();
    };
    body.textContent = '';
    body.append(
      el('h2', { textContent: j.code + ' ' + j.title + '（' + j.type + '）' }),
      el('div', { className: 'filters', style: d.closed ? 'background:#fff4e5;border-color:#e0b070' : '' },
        el('b', { textContent: '職缺狀態：' }),
        el('label', { style: 'margin:0 12px' }, el('input', { type: 'radio', name: 'jstate', checked: !d.closed, onchange: () => { delete d.closed; changed(); renderJob(); } }), ' 開放中'),
        el('label', {}, el('input', { type: 'radio', name: 'jstate', checked: !!d.closed, onchange: () => { cur[job] = { closed: true, must: d.must, bonus: d.bonus }; changed(); renderJob(); } }), ' 已關閉（招滿或下架）'),
        el('div', { className: 'msg', textContent: d.closed
          ? '已關閉：不再把投其他職缺的人推薦到這個職缺。原本投這個職缺的人仍照常判定、保留紀錄。'
          : '開放中：投其他職缺的人，若符合這個職缺的必要條件，會列在「判定結果」最下方的跨職缺推薦。' })),
      el('h3', { textContent: '必要條件（' + d.must.length + ' 條）：全部符合＝符合；有沒寫到的＝待確認；寫了但不符＝未達（不淘汰，都保留紀錄）' }),
      el('div', { className: 'k-must' }, ...d.must.map((_, i) => card(d.must, i, 'must'))),
      el('button', { textContent: '＋ 新增必要條件', onclick: () => add('must') }),
      el('h3', { textContent: '加分條件（' + d.bonus.length + ' 條）：每條 1 分，只用來排序；同分依投遞時間先到先排' }),
      el('div', { className: 'k-bonus' }, ...d.bonus.map((_, i) => card(d.bonus, i, 'bonus'))),
      el('button', { textContent: '＋ 新增加分條件', onclick: () => add('bonus') }));
  }

  function showErr(j) {
    msg.className = 'msg err';
    msg.textContent = j.error || '發生錯誤';
    if (j.errors) msg.append(el('ul', {}, ...j.errors.map((e) => el('li', { textContent: e }))));
  }
  function countsTable(before, after) {
    const keys = [['pass', '符合'], ['pending', '待確認'], ['fail', '未達'], ['recommend', '建議推薦（他職缺）'], ['possible', '可能適合（他職缺）']];
    const tb = el('tbody');
    meta.jobs.forEach((j) => {
      const b = before[j.code], a = after[j.code];
      tb.append(el('tr', {}, el('td', { textContent: j.code + ' ' + j.title }), ...keys.map(([k]) => {
        const diff = a[k] - b[k];
        return el('td', { textContent: b[k] === a[k] ? String(a[k]) : b[k] + ' → ' + a[k], style: diff ? 'background:#fff4c2;font-weight:bold' : '' });
      })));
    });
    return window.fxTable([28, 14, 14, 14, 15, 15], el('thead', {}, el('tr', {}, el('th', { textContent: '職缺' }), ...keys.map(([, t]) => el('th', { textContent: t })))), tb);
  }
  function changesList(cs) { return el('ul', {}, ...cs.map((c) => el('li', { textContent: c }))); }
  // 人才庫主動提醒：曾標備取／不適合的人，依新條件變成符合
  function talentBox(ts) {
    if (!ts || !ts.length) return '';
    return el('div', { style: 'background:#e8f4ea;border:1px solid #8cc79a;border-radius:6px;padding:6px 10px;margin:8px 0' },
      el('b', { textContent: '人才庫提醒：' + ts.length + ' 位曾標「備取／不適合」的人，依新條件符合（不會改動您先前的決定）' }), changesList(ts));
  }
  function movesBox(ms) {
    if (!ms || !ms.length) return el('p', { className: 'msg', textContent: '名次與狀態：沒有任何人變動。' });
    return el('details', { open: ms.length <= 15 }, el('summary', { textContent: '名次或狀態有變動的人（' + ms.length + ' 位，只在您的畫面顯示）' }), changesList(ms));
  }

  async function preview() {
    msg.className = 'msg'; msg.textContent = '試算中…'; result.textContent = '';
    const j = await (await fetch('/api/rules-preview', { method: 'POST', headers: H, body: JSON.stringify({ jobs: cur }) })).json();
    if (!j.ok) return showErr(j);
    if (!j.changes.length) { msg.textContent = '條件沒有任何變更。'; return; }
    msg.className = 'msg ok'; msg.textContent = '試算結果（尚未儲存）：黃底是人數有變動的地方。';
    result.append(el('b', { textContent: '修改內容' }), changesList(j.changes), countsTable(j.before, j.after), talentBox(j.talent), movesBox(j.moves));
  }
  async function save() {
    if (!dirty()) { msg.className = 'msg'; msg.textContent = '條件沒有任何變更。'; return; }
    if (!reason.value.trim()) { msg.className = 'msg err'; msg.textContent = '請填寫修改原因'; reason.focus(); return; }
    msg.className = 'msg'; msg.textContent = '儲存中…'; result.textContent = '';
    const j = await (await fetch('/api/rules-save', { method: 'POST', headers: H, body: JSON.stringify({ jobs: cur, baseVersion: meta.version, reason: reason.value }) })).json();
    if (!j.ok) return showErr(j);
    reason.value = '';
    await load(true);
    msg.className = 'msg ok'; msg.textContent = '已儲存為第 ' + j.version + ' 版，判定已重新計算（到「判定結果」分頁查看）。舊版已備份，可在下方還原。';
    result.append(el('b', { textContent: '修改內容' }), changesList(j.changes), countsTable(j.before, j.after), talentBox(j.talent), movesBox(j.moves));
  }
  function discard() {
    if (!dirty()) return;
    if (!confirm('放棄所有尚未儲存的修改？')) return;
    cur = clone(orig); msg.textContent = ''; result.textContent = ''; renderAll();
  }
  async function restore(h) {
    if (dirty() && !confirm('目前有尚未儲存的修改，還原會一併放棄。繼續？')) return;
    const why = prompt('把條件還原成第 ' + h.fromVersion + ' 版（這次修改之前的樣子）。\n請輸入還原原因（必填）：');
    if (!why || !why.trim()) return;
    const j = await (await fetch('/api/rules-restore', { method: 'POST', headers: H, body: JSON.stringify({ backup: h.backup, reason: why }) })).json();
    if (!j.ok) return showErr(j);
    await load(true);
    msg.className = 'msg ok'; msg.textContent = '已還原並儲存為第 ' + j.version + ' 版，判定已重新計算。';
    result.textContent = '';
    result.append(el('b', { textContent: '還原內容' }), changesList(j.changes), countsTable(j.before, j.after), talentBox(j.talent), movesBox(j.moves));
  }
  function renderHistory() {
    hist.textContent = '';
    if (!meta.history.length) { hist.append(el('p', { className: 'dim', textContent: '還沒有從這個畫面修改過條件。' })); return; }
    const tb = el('tbody');
    meta.history.forEach((h) => tb.append(el('tr', {},
      el('td', { textContent: new Date(h.at).toLocaleString('zh-TW', { hour12: false }) }),
      el('td', { textContent: '第 ' + h.fromVersion + ' → ' + h.toVersion + ' 版' + (h.restoredFrom ? '（還原）' : '') }),
      el('td', { textContent: h.reason }),
      el('td', {}, changesList(h.changes), h.talent ? el('div', { className: 'ok', textContent: '人才庫提醒 ' + h.talent.length + ' 位：' + h.talent.map((t) => t.split('：')[1].split('（')[0]).join('、') }) : ''),
      el('td', {}, el('button', { textContent: '還原成第 ' + h.fromVersion + ' 版', onclick: () => restore(h) })))));
    hist.append(window.fxTable([14, 11, 25, 36, 14], el('thead', {}, el('tr', {}, ...['時間', '版本', '原因', '修改內容', '還原'].map((t) => el('th', { textContent: t })))), tb));
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p8 = () => load(false);
})();
