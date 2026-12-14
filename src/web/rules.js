// 「評分條件設定」分頁：系統計算評分用的所有設定都在這裡確認與修改，也可以新增職缺。
// - 職缺：基本資料（名稱、全職／兼職、對應關鍵字、薪資、地點）、開放／關閉、必要條件、加分條件
// - 全部職缺共用：同義詞表、跨職缺推薦門檻、人才庫的決定、旗標
// 先「試算」看各職缺人數怎麼變，再填原因「儲存」；儲存後判定立即重算（職缺對應有變時會重新匯入信件），人工覆核不受影響；舊版自動備份、可還原。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const MUST_LABEL = { years: '相關正職年資至少幾年', keyword: '履歷有寫到關鍵字', license: '證照／駕照', schedule: '可排班時數（C 打工平台篩選題）', manual: '一律條件待確認，需電話詢問' };
  const BONUS_LABEL = { keyword: '履歷有寫到關鍵字', toeic: '多益分數', weekday_daytime: '平日白天可排班（篩選題）' };
  const BOX = 'border:1px solid #d6e0ee;border-radius:6px;margin:8px 0;padding:6px 10px';
  // 整頁的設定都可縮放（2026-12-11 依使用者要求）：每一區是 details.sfold，預設收合、點標題展開；
  // 重畫（換職缺、試算、新增條件）時以 key 保留展開狀態；上方「全部展開／全部收合」
  const OPEN = new Set();
  const fold = (key, title, ...kids) => {
    const d = el('details', { className: 'sfold', style: BOX, open: OPEN.has(key) }, el('summary', { textContent: title }), ...kids);
    d.addEventListener('toggle', () => { if (d.open) OPEN.add(key); else OPEN.delete(key); });
    return d;
  };
  const FOLD_KEYS = ['how', 'job', 'state', 'review', 'must', 'bonus', 'syn', 'rec', 'talent', 'flags', 'hist'];
  const foldAll = (open) => { FOLD_KEYS.forEach((k) => (open ? OPEN.add(k) : OPEN.delete(k))); document.querySelectorAll('#p8 details.sfold').forEach((d) => { d.open = open; }); };
  const page = $('#p8');
  let meta = null, orig = null, S = null, job = 'J01';

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const dirty = () => !!S && !same(orig, S);
  const jobDef = (c, from) => (from || S).jobDefs.find((j) => j.code === c);
  const isNewJob = (c) => !jobDef(c, orig);
  const jobDirty = (c) => isNewJob(c) || !same(orig.rules[c], S.rules[c]) || !same(jobDef(c, orig), jobDef(c));
  // 關鍵字組 ⇄ 文字：與「進階搜尋」同一種寫法——每一行是一個條件，同義詞用「|」或「或」隔開（舊寫法「、」「,」也接受）
  const g2t = (g) => (g || []).map((x) => x.join(' | ')).join('\n');
  const t2g = (t) => t.split('\n').map((l) => l.split(/\s*(?:\||｜|或|、|,|，)\s*/).map((w) => w.trim()).filter(Boolean)).filter((x) => x.length);
  const w2t = (w) => (w || []).join('、');
  const t2w = (t) => t.split(/[、|｜,，\n]/).map((x) => x.trim()).filter(Boolean);

  const jobSel = el('select', { onchange: () => { job = jobSel.value; banner.textContent = ''; renderJob(); } });
  const body = el('div');
  const shared = el('div');
  const banner = el('div');
  const reason = el('input', { placeholder: '例如：主管表示 Docker／K8s 只是寫好看的，不列加分', style: 'width:100%;box-sizing:border-box' });
  const msg = el('div', { className: 'msg' });
  const result = el('div');
  const hist = el('div');
  const ver = el('span');
  const delBox = el('div');

  page.append(el('h1', { textContent: '評分條件設定' }),
    el('div', { className: 'filters' }, el('div', { className: 'bar' }, el('label', {}, '職缺 ', jobSel), el('button', { textContent: '＋ 新增職缺', onclick: addJob }), el('button', { className: 'clr', textContent: '刪除這個職缺', title: '刪除目前選的職缺（儲存後才生效，可還原）', onclick: deleteJob }), ver, el('button', { textContent: '全部展開', onclick: () => foldAll(true) }), el('button', { textContent: '全部收合', onclick: () => foldAll(false) })), delBox),
    body,
    el('h2', { textContent: '全部職缺共用的評分設定' }),
    shared,
    el('fieldset', { className: 'ops' }, el('legend', { textContent: '儲存' }),
      el('label', {}, '修改原因（必填，會留在修改紀錄）', reason),
      el('div', { className: 'bar' }, el('button', { textContent: '試算（不儲存）', onclick: preview }), el('button', { className: 'primary', textContent: '儲存並重新判定', onclick: save }), el('button', { textContent: '放棄所有修改', onclick: discard })),
      msg, result),
    fold('hist', '修改紀錄', hist));

  window.addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  async function load(force) {
    if (meta && !force) return;
    if (dirty() && !force) return;
    meta = await (await fetch('/api/rules')).json();
    orig = { rules: meta.rules, jobDefs: meta.jobs, synonyms: meta.synonyms, flags: meta.flags, recommend: meta.recommend, talentPool: meta.talentPool };
    S = clone(orig);
    if (!jobDef(job)) job = S.jobDefs[0].code;
    renderAll();
  }
  function renderAll() {
    ver.textContent = '　目前第 ' + meta.version + ' 版（暫定）';
    renderJobSel(); renderDeleted(); renderJob(); renderShared(); renderHistory();
  }
  function renderJobSel() {
    jobSel.textContent = '';
    S.jobDefs.forEach((j) => jobSel.add(new Option((j.title || '（未命名的新職缺）') + (S.rules[j.code].closed ? '［已關閉］' : '') + (isNewJob(j.code) ? '（新增，未儲存）' : jobDirty(j.code) ? '（已修改，未儲存）' : ''), j.code)));
    jobSel.value = job;
  }
  function renderDeleted() {
    delBox.textContent = '';
    const gone = orig ? orig.jobDefs.filter((o) => !jobDef(o.code)) : [];
    if (!gone.length) return;
    delBox.append(el('div', { style: BOX + ';background:#fdecec;border-color:#e8a0a0' }, el('b', { textContent: '要刪除的職缺（尚未儲存）：' }),
      ...gone.map((o) => el('span', { style: 'margin-left:10px' }, o.title + ' ', el('button', { textContent: '復原', onclick: () => undoDelete(o.code) })))));
  }
  const changed = () => { renderJobSel(); renderDeleted(); result.textContent = ''; };

  const full = 'width:100%;box-sizing:border-box';
  function numIn(obj, key, attrs) {
    return el('input', Object.assign({ type: 'number', value: obj[key] ?? '', style: 'width:80px', oninput: (e) => { obj[key] = e.target.value === '' ? undefined : Number(e.target.value); changed(); } }, attrs || {}));
  }
  function textIn(obj, key, ph, style) {
    return el('input', { value: obj[key] || '', placeholder: ph || '', style: style || full, oninput: (e) => { obj[key] = e.target.value; changed(); } });
  }
  function groupsIn(obj, key, rows, ph) {
    return el('textarea', { value: g2t(obj[key]), rows: rows || 2, placeholder: ph || '', style: full + ';font:inherit', oninput: (e) => { obj[key] = t2g(e.target.value); changed(); } });
  }
  function wordsIn(obj, key, ph) {
    return el('input', { value: w2t(obj[key]), placeholder: ph || '', style: full, oninput: (e) => { obj[key] = t2w(e.target.value); changed(); } });
  }
  function selectIn(obj, key, options, after) {
    const s = el('select', { onchange: (e) => { obj[key] = e.target.value; changed(); if (after) after(); } });
    options.forEach((o) => s.add(new Option(o, o)));
    s.value = obj[key] || '';
    return s;
  }
  const row = (label, ...k) => el('div', { style: 'display:grid;grid-template-columns:170px 1fr;gap:8px;align-items:start;margin:4px 0' }, el('span', { className: 'dim', textContent: label }), el('div', {}, ...k));

  function fields(r, kind) {
    if (kind === 'must') {
      if (r.type === 'years') return [row('至少幾年', numIn(r, 'minYears', { min: 0.5, step: 0.5 }), ' 年（只算正職；工作性質未註明的列為條件待確認）'), row('相關經驗的關鍵字', groupsIn(r, 'groups', 2, '例如：Java')), row('含這些字的經歷不列計', wordsIn(r, 'exclude', '例如：門市、個人保險（可留白）'))];
      if (r.type === 'keyword' || r.type === 'license') return [row('關鍵字', groupsIn(r, 'groups', 2, '每行一個條件；同義詞用 | 隔開，例如：SQL | MySQL'))];
      if (r.type === 'schedule') {
        // 營業日：只算這幾天的時數；只能在其他日子排班者＝未達（例如公司週六日未營業）
        const days = el('div', {}, ...'一二三四五六日'.split('').map((d, i) => el('label', { style: 'margin-right:10px' }, el('input', { type: 'checkbox', checked: !r.businessDays || r.businessDays.includes(i), onchange: (e) => {
          const cur = r.businessDays || [0, 1, 2, 3, 4, 5, 6];
          const next = [0, 1, 2, 3, 4, 5, 6].filter((x) => (x === i ? e.target.checked : cur.includes(x)));
          if (next.length === 7) delete r.businessDays; else r.businessDays = next;
          changed();
        } }), ' 週' + d)));
        return [row('時數', '每週至少 ', numIn(r, 'minWeeklyHours', { min: 1 }), ' 小時，每次至少 ', numIn(r, 'minSessionHours', { min: 1 }), ' 小時'), row('營業日（只算這幾天）', days), row('沒回答時要問的問題', textIn(r, 'question'))];
      }
      if (r.type === 'manual') return [row('要問的問題', textIn(r, 'question')), row('履歷寫到這些字時引用（不改狀態）', groupsIn(r, 'hintGroups', 1, '可留白'))];
    } else {
      const w = row('權重', numIn(r, 'weight', { min: 0.1, max: 10, step: 0.5, placeholder: '1' }));
      if (r.type === 'keyword') return [row('關鍵字', groupsIn(r, 'groups', 2, '每行一個條件；同義詞用 | 隔開')), w];
      if (r.type === 'toeic') return [row('門檻', '多益至少 ', numIn(r, 'min', { min: 10, step: 5 }), ' 分'), w];
      if (r.type === 'weekday_daytime') return [w];
    }
    return [row('', el('span', { className: 'err', textContent: '請先選擇類型' }))];
  }

  function card(list, i, kind) {
    const r = list[i];
    const d = S.rules[job];
    const LABEL = kind === 'must' ? MUST_LABEL : BONUS_LABEL;
    const type = el('select', { onchange: (e) => {
      const t = e.target.value;
      const keep = { id: r.id, label: r.label, type: t };
      if (['years', 'keyword', 'license'].includes(t) && r.groups) keep.groups = r.groups;
      if (t === 'years') { keep.minYears = r.minYears || 1; keep.exclude = []; }
      if (t === 'schedule') { keep.minWeeklyHours = 24; keep.minSessionHours = 4; keep.question = ''; }
      if (t === 'manual') keep.question = r.question || '';
      if (t === 'toeic') keep.min = 650;
      if (['keyword', 'license', 'years'].includes(t) && !keep.groups) keep.groups = [];
      list[i] = keep; changed(); renderJob();
    } });
    if (!r.type) type.add(new Option('（請選擇）', ''));
    Object.entries(LABEL).forEach(([k, v]) => type.add(new Option(v, k)));
    type.value = r.type || '';
    const move = (n) => { const j = i + n; if (j < 0 || j >= list.length) return; [list[i], list[j]] = [list[j], list[i]]; changed(); renderJob(); };
    const other = kind === 'must' ? d.bonus : d.must;
    const canMove = kind === 'must' ? ['years', 'keyword', 'license'].includes(r.type) : r.type === 'keyword';
    const moveTo = () => {
      const note = kind === 'must' ? (r.type === 'years' ? '改成加分後只看履歷有沒有寫到關鍵字，不再要求年資。' : '') + '這條不再影響符合／條件待確認／未達，只影響排序。' : '這條會變成必要條件：履歷沒寫到的人會變成「條件待確認」。';
      if (!confirm('把「' + r.label + '」' + (kind === 'must' ? '改成加分條件' : '改成必要條件') + '？\n' + note)) return;
      list.splice(i, 1);
      other.push({ id: r.id, label: r.label, type: 'keyword', groups: r.groups || [] });
      changed(); renderJob();
    };
    const del = () => {
      if (kind === 'must' && list.length <= 1 && !confirm('刪掉後這個職缺就沒有必要條件：所有應徵者都會列為「條件待確認」並標示「尚未設定必要條件」，交由人資確認。確定嗎？')) return;
      if (!confirm('刪除「' + (r.label || '未命名') + '」？（儲存前都可以按「放棄所有修改」復原）')) return;
      list.splice(i, 1); changed(); renderJob();
    };
    const kwKey = r.type === 'manual' ? 'hintGroups' : 'groups';
    const hasKw = ['years', 'keyword', 'license', 'manual'].includes(r.type);
    const toSearch = () => {
      const q = g2t(r[kwKey]);
      if (!q.trim()) { alert('這條還沒有關鍵字'); return; }
      if (isNewJob(job)) { alert('新職缺要先儲存，才能到履歷資料庫試搜'); return; }
      showPage('p7'); window.openAdvancedSearch({ q, job, from: 'rules' });
    };
    return el('fieldset', { style: BOX.replace('margin:8px 0', 'margin:6px 0') },
      el('div', { className: 'bar', style: 'margin:2px 0' },
        el('b', { textContent: (i + 1) + '.' }),
        el('input', { value: r.label || '', placeholder: '條件名稱（會顯示在判定理由）', style: 'flex:1;min-width:220px', oninput: (e) => { r.label = e.target.value; changed(); } }),
        type,
        el('button', { textContent: '↑', title: '往上移', disabled: i === 0, onclick: () => move(-1) }),
        el('button', { textContent: '↓', title: '往下移', disabled: i === list.length - 1, onclick: () => move(1) }),
        el('button', { textContent: kind === 'must' ? '改成加分' : '改成必要', disabled: !canMove, title: canMove ? '' : '這個類型不能轉換', onclick: moveTo }),
        hasKw ? el('button', { textContent: '到履歷資料庫試搜', title: '把這條的關鍵字帶到「履歷資料庫」的關鍵字搜尋（不套用同義詞表，範圍可自選）', onclick: toSearch }) : '',
        el('button', { className: 'clr', textContent: '刪除', onclick: del })),
      ...fields(r, kind));
  }

  // 職缺基本資料：名稱、全職／兼職、對應關鍵字（匯入時用來把履歷歸到這個職缺）、薪資範圍與地點（旗標用）
  function jobBox(j) {
    const sal = j.salary;
    const typeSel = selectIn(j, 'type', meta.options.jobTypes);
    const unitSel = selectIn(sal, 'unit', meta.options.salaryUnits);
    const salNum = (k) => el('input', { type: 'number', min: 0, value: sal[k] ?? '', style: 'width:100px', oninput: (e) => { sal[k] = e.target.value === '' ? undefined : Number(e.target.value); changed(); } });
    return fold('job', '職缺資料',
      row('職缺名稱', el('input', { value: j.title || '', placeholder: '例如：資料工程師', style: full, oninput: (e) => { j.title = e.target.value; changed(); h2.textContent = heading(); } })),
      row('全職／兼職', typeSel), // 說明文字已依使用者要求移除（2026-12-11）
      row('對應關鍵字', wordsIn(j, 'keywords', '例如：資料工程師、Data Engineer（用「、」隔開）')), // 下方說明已依使用者要求移除（2026-12-11）
      row('薪資範圍', unitSel, ' ', salNum('min'), ' ～ ', salNum('max')),
      row('工作地點', textIn(j, 'location', '例如：臺北市內湖區')));
  }
  let h2 = null;
  const heading = () => { const j = jobDef(job); return j.title || '（未命名的新職缺）'; }; // 標題不再附（全職／兼職）（2026-12-11 依使用者要求）

  function renderJob() {
    const d = S.rules[job];
    const j = jobDef(job);
    const add = (kind) => {
      d[kind].push({ id: '', label: '', type: 'keyword', groups: [] });
      OPEN.add(kind); changed(); renderJob();
      const ins = body.querySelectorAll('.k-' + kind + ' input[placeholder^="條件名稱"]'); if (ins.length) ins[ins.length - 1].focus();
    };
    const maxBonus = Math.round(d.bonus.reduce((n, b) => n + (b.weight || 1), 0) * 10) / 10;
    const weighted = d.bonus.some((b) => b.weight && b.weight !== 1);
    h2 = el('h2', { textContent: heading() });
    body.textContent = '';
    body.append(
      h2,
      isNewJob(job) ? el('div', { style: BOX + ';background:#e8f4ea;border-color:#8cc79a' }, el('b', { textContent: '這是新增的職缺，尚未儲存。' }), ' 請填好職缺資料與至少一條必要條件，試算後填原因儲存。 ', el('button', { textContent: '移除這個新職缺', onclick: removeNewJob })) : '',
      jobBox(j),
      fold('state', '職缺狀態：' + (d.closed ? '已關閉' : '開放中'), el('div', { className: 'filters', style: d.closed ? 'background:#fff4e5;border-color:#e0b070' : '' },
        el('label', { style: 'margin:0 12px' }, el('input', { type: 'radio', name: 'jstate', checked: !d.closed, onchange: () => { delete d.closed; changed(); renderJob(); } }), ' 開放中'),
        el('label', {}, el('input', { type: 'radio', name: 'jstate', checked: !!d.closed, onchange: () => { d.closed = true; changed(); renderJob(); } }), ' 已關閉（招滿或下架）'))),
      reviewBox(d),
      banner,
      fold('must', '必要條件（' + d.must.length + ' 條）',
        el('div', { className: 'k-must' }, ...d.must.map((_, i) => card(d.must, i, 'must'))),
        el('button', { textContent: '＋ 新增必要條件', onclick: () => add('must') }), ' ', window.aiBtn('rules-draft', 'AI 從職缺說明產生草稿…', () => aiDraft(d, j))),
      fold('bonus', '加分條件（' + d.bonus.length + ' 條，最高 ' + maxBonus + ' 分' + (weighted ? '，有設權重' : '') + '）',
        el('div', { className: 'k-bonus' }, ...d.bonus.map((_, i) => card(d.bonus, i, 'bonus'))),
        el('button', { textContent: '＋ 新增加分條件', onclick: () => add('bonus') })));
  }

  // AI 輔助（2026-12-14）：貼上職缺說明 → AI 提出必要／加分條件草稿 → 勾選加入（還沒儲存；照原流程試算、填原因後儲存）
  function aiDraft(d, j) {
    const dlg = el('dialog', { className: 'xfer' });
    const close = () => { dlg.close(); dlg.remove(); };
    const ta = el('textarea', { rows: 8, style: 'width:100%;box-sizing:border-box;font:inherit', placeholder: '貼上這個職缺的職缺說明（工作內容、條件要求…）' });
    const out = el('div');
    const run = window.aiBtn('rules-draft', 'AI 產生草稿', async (bt) => {
      const x = await window.aiCall('rules-draft', { title: j.title || '', text: ta.value }, bt);
      if (!x.ok) return;
      const items = [...x.result.must.map((c) => ({ kind: 'must', c })), ...x.result.bonus.map((c) => ({ kind: 'bonus', c }))];
      const boxes = items.map((it) => el('input', { type: 'checkbox', checked: true }));
      out.replaceChildren(window.aiNote('AI 草稿（暫定；勾選要加入的條件，加入後仍可修改，要按「試算」並填原因儲存才生效）'),
        ...items.map((it, i) => el('label', { style: 'display:block;margin:3px 0' }, boxes[i], ' ' + (it.kind === 'must' ? '必要：' : '加分：') + it.c.label, el('span', { className: 'dim', textContent: '　關鍵字：' + it.c.groups.map((g) => g.join(' | ')).join('；') }))),
        items.length ? el('button', { type: 'button', className: 'primary', textContent: '加入勾選的條件', onclick: () => {
          items.forEach((it, i) => { if (boxes[i].checked) d[it.kind].push({ id: '', label: it.c.label, type: 'keyword', groups: it.c.groups }); });
          OPEN.add('must'); OPEN.add('bonus'); changed(); renderJob(); close();
        } }) : el('div', { className: 'dim', textContent: 'AI 沒有提出條件' }));
    });
    dlg.append(el('h3', { textContent: 'AI 從職缺說明產生條件草稿｜' + (j.title || '新職缺') }), ta, el('div', { className: 'bar', style: 'margin:6px 0' }, run, el('button', { type: 'button', textContent: '關閉', onclick: close })), out);
    dlg.addEventListener('cancel', close);
    document.body.append(dlg); dlg.showModal();
  }

  // 這個職缺的覆核期限（沒填＝人資規則選項）與履歷覆核時優先顯示的欄位（2026-12-10 依使用者要求）
  function reviewBox(d) {
    const od = d.overdue || {};
    const def = meta.options.overdueDefault;
    const setOd = (k, v) => { const o = Object.assign({}, d.overdue || {}); if (v === '' || v === undefined) delete o[k]; else o[k] = v; if (Object.keys(o).length) d.overdue = o; else delete d.overdue; changed(); };
    const days = el('input', { type: 'number', min: 1, max: 60, step: 1, value: od.days ?? '', placeholder: String(def.days), style: 'width:70px', oninput: (e) => setOd('days', e.target.value === '' ? '' : Number(e.target.value)) });
    const unit = el('select', { onchange: (e) => setOd('unit', e.target.value) }, new Option('（同人資規則選項）', ''), new Option('日曆天', 'calendar'), new Option('工作天（週一到週五）', 'workday'));
    unit.value = od.unit || '';
    const rf = d.reviewFields || [];
    const pick = el('div', {}, ...meta.options.resumeFields.map(([k, t]) => el('label', { style: 'margin-right:12px;white-space:nowrap' }, el('input', { type: 'checkbox', checked: rf.includes(k), onchange: (e) => {
      const cur = d.reviewFields || [];
      const next = e.target.checked ? [...cur, k] : cur.filter((x) => x !== k);
      if (next.length) d.reviewFields = next; else delete d.reviewFields;
      changed(); order.textContent = orderText();
    } }), ' ' + t)));
    const orderText = () => (d.reviewFields && d.reviewFields.length ? '顯示順序（依勾選先後）：' + d.reviewFields.map((k) => (meta.options.resumeFields.find(([x]) => x === k) || [k, k])[1]).join(' → ') : '沒有勾選：履歷覆核照原本的欄位顯示。');
    const order = el('div', { className: 'dim', textContent: orderText() });
    return fold('review', '覆核期限與覆核優先欄位',
      row('履歷待覆核期限', '收到履歷後超過 ', days, ' ', unit, ' 仍未處理＝逾期'),
      row('覆核時優先顯示', pick, order));
  }

  function addJob() {
    // 刪過的職缺代碼不再使用（meta.usedCodes），舊的覆核紀錄才不會接到新職缺
    const n = Math.max(0, ...S.jobDefs.map((j) => Number(j.code.slice(1)) || 0), ...(meta.usedCodes || []).map((c) => Number(String(c).slice(1)) || 0)) + 1;
    const code = 'J' + String(n).padStart(2, '0');
    S.jobDefs.push({ code, title: '', type: '全職', keywords: [], salary: { unit: '月薪', min: undefined, max: undefined }, location: '' });
    S.rules[code] = { must: [{ id: '', label: '', type: 'keyword', groups: [] }], bonus: [] };
    job = code; banner.textContent = '';
    OPEN.add('job'); OPEN.add('must');
    changed(); renderJob();
    const t = body.querySelector('input[placeholder^="例如：資料工程師"]'); if (t) t.focus();
  }
  // 刪除已儲存的職缺（2026-12-08 依使用者要求）：先從畫面拿掉，試算會列出受影響的應徵者與覆核紀錄，填原因儲存後才生效；儲存前可「復原」
  function deleteJob() {
    if (isNewJob(job)) return removeNewJob();
    if (S.jobDefs.length <= 1) { alert('至少要保留一個職缺'); return; }
    const t = jobDef(job).title;
    if (!confirm('刪除職缺「' + t + '」？\n\n・投這個職缺的人會改列「未對應職缺」（在履歷覆核的「無法判定的履歷」，可用「修正履歷欄位」改應徵職缺）\n・這個職缺的人資決定會保留在資料庫，但不再顯示\n・儲存前可以按「復原」；按「試算」可以先看影響幾個人\n\n只是暫停招募的話，請改設「已關閉」。')) return;
    S.jobDefs = S.jobDefs.filter((j) => j.code !== job);
    delete S.rules[job];
    job = S.jobDefs[0].code;
    changed(); renderJob();
  }
  function undoDelete(code) {
    const d = jobDef(code, orig);
    if (!d) return;
    S.jobDefs.push(clone(d));
    S.jobDefs.sort((a, b) => a.code.localeCompare(b.code));
    S.rules[code] = clone(orig.rules[code]);
    job = code; changed(); renderJob();
  }
  function removeNewJob() {
    if (!isNewJob(job) || !confirm('移除尚未儲存的新職缺 ' + job + '？')) return;
    S.jobDefs = S.jobDefs.filter((j) => j.code !== job);
    delete S.rules[job];
    job = S.jobDefs[0].code;
    changed(); renderJob();
  }

  // 全部職缺共用：同義詞表、跨職缺推薦門檻、人才庫的決定、旗標
  function renderShared() {
    shared.textContent = '';
    const syn = el('div');
    const synAi = el('div');
    const drawSyn = () => {
      syn.textContent = '';
      S.synonyms.forEach((s, i) => syn.append(el('div', { className: 'bar', style: 'margin:3px 0' },
        el('input', { value: s.name || '', placeholder: '組名', style: 'width:180px', oninput: (e) => { s.name = e.target.value; changed(); } }),
        el('input', { value: (s.words || []).join(' | '), placeholder: '同一組的詞，用 | 隔開，例如：SRS | 需求規格書', style: 'flex:1;min-width:300px', oninput: (e) => { s.words = e.target.value.split(/\s*(?:\||｜|、|,|，)\s*/).map((w) => w.trim()).filter(Boolean); changed(); } }),
        el('button', { className: 'clr', textContent: '刪除', onclick: () => { S.synonyms.splice(i, 1); changed(); drawSyn(); } }))));
      if (!S.synonyms.length) syn.append(el('p', { className: 'dim', textContent: '目前沒有同義詞。' }));
    };
    drawSyn();
    const p = S.recommend.possible;
    const tp = S.talentPool;
    const decs = meta.options.decisions;
    shared.append(
      fold('syn', '同義詞表（判定用）',
        syn, el('button', { textContent: '＋ 新增一組同義詞', onclick: () => { S.synonyms.push({ name: '', words: [] }); changed(); drawSyn(); const ins = syn.querySelectorAll('input'); if (ins.length) ins[ins.length - 2].focus(); } }),
        // AI 輔助（2026-12-14）：從履歷的技能詞找寫法不同、意思相同的詞；按「加入」才放進同義詞表（仍要試算、儲存）
        ' ', window.aiBtn('synonyms', 'AI 建議同義詞', async (bt) => {
          const x = await window.aiCall('synonyms', {}, bt);
          if (!x.ok) return;
          const have = new Set(S.synonyms.flatMap((g) => (g.words || []).map((w) => w.toLowerCase())));
          const gs = x.result.groups.filter((g) => g.words.some((w) => !have.has(w.toLowerCase())));
          synAi.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 建議的同義詞（按「加入」放進上面的同義詞表；要試算並填原因儲存才生效）'),
            ...(gs.length ? gs.map((g) => { const b = el('button', { type: 'button', textContent: '加入' }); b.onclick = () => { S.synonyms.push({ name: g.name, words: g.words }); changed(); drawSyn(); b.disabled = true; b.textContent = '已加入'; }; return el('div', { className: 'bar', style: 'margin:3px 0' }, el('b', { textContent: g.name || '（未命名）' }), el('span', { textContent: g.words.join(' | ') }), b); }) : [el('div', { className: 'dim', textContent: 'AI 沒有新的建議' })])));
        }), synAi),
      fold('rec', '跨職缺推薦',
        el('label', {}, el('input', { type: 'checkbox', checked: p.enabled !== false, onchange: (e) => { p.enabled = e.target.checked; changed(); } }), ' 列出「可能適合」，條件是至少已符合 '),
        numIn(p, 'minPassMust', { min: 1, step: 1, style: 'width:60px' }), ' 條必要條件'),
      fold('talent', '人才庫回撈',
        ...decs.map((x) => el('label', { style: 'margin-right:14px' }, el('input', { type: 'checkbox', checked: tp.decisions.includes(x), onchange: (e) => { tp.decisions = decs.filter((y) => (y === x ? e.target.checked : tp.decisions.includes(y))); changed(); } }), ' 曾標「' + x + '」'))),
      fold('flags', '旗標（只標示，不影響判定、不扣分）',
        row('全職：通勤範圍內的縣市', wordsIn(S.flags, 'commuteOk', '例如：臺北市、新北市')),
        row('兼職：通勤範圍內的縣市', wordsIn(S.flags, 'commuteOkParttime', '例如：臺北市、新北市')),
        row('履歷寫到這些字＝可北上', wordsIn(S.flags, 'northPhrases', '例如：可北上、可搬遷'))));
  }

  function showErr(j) {
    msg.className = 'msg err';
    msg.textContent = j.error || '發生錯誤';
    if (j.errors) msg.append(el('ul', {}, ...j.errors.map((e) => el('li', { textContent: e }))));
  }
  function countsTable(before, after) {
    const keys = [['pass', '符合'], ['pending', '條件待確認'], ['fail', '未達'], ['recommend', '建議推薦（他職缺）'], ['possible', '可能適合（他職缺）']];
    const tb = el('tbody');
    Object.keys(after).forEach((code) => {
      const b = before[code], a = after[code];
      const t = (jobDef(code) || {}).title || '';
      tb.append(el('tr', {}, el('td', { textContent: (t || '（未命名的新職缺）') + (b ? '' : '（新增）') }), ...keys.map(([k]) => {
        const diff = !b ? a[k] > 0 : a[k] !== b[k];
        return el('td', { textContent: !b || b[k] === a[k] ? String(a[k]) : b[k] + ' → ' + a[k], style: diff ? 'background:#fff4c2;font-weight:bold' : '' });
      })));
    });
    return window.fxTable([28, 14, 14, 14, 15, 15], el('thead', {}, el('tr', {}, el('th', { textContent: '職缺' }), ...keys.map(([, t]) => el('th', { textContent: t })))), tb);
  }
  function changesList(cs) { return el('ul', {}, ...cs.map((c) => el('li', { textContent: c }))); }
  // 人才庫主動提醒：曾標備取／不適合的人，依新條件變成符合
  function talentBox(ts) {
    if (!ts || !ts.length) return '';
    return el('div', { style: 'background:#e8f4ea;border:1px solid #8cc79a;border-radius:6px;padding:6px 10px;margin:8px 0' },
      el('b', { textContent: '人才庫提醒：' + ts.length + ' 位曾標「' + S.talentPool.decisions.join('／') + '」的人，依新條件符合（不會改動您先前的決定）' }), changesList(ts));
  }
  function movesBox(ms) {
    if (!ms || !ms.length) return el('p', { className: 'msg', textContent: '名次與狀態：沒有任何人變動。' });
    return el('details', { open: ms.length <= 15 }, el('summary', { textContent: '名次或狀態有變動的人（' + ms.length + ' 位，只在您的畫面顯示）' }), changesList(ms));
  }
  function remapBox(j) {
    if (!j.remapNeeded) return '';
    return el('div', { style: BOX + ';background:#eef4fb' }, el('b', { textContent: '職缺對應：' }),
      j.remap && j.remap.length
        ? el('span', {}, '儲存時會重新匯入信件，下列投遞會改對應到別的職缺（上方人數尚未反映這項變動，儲存後才會）：', changesList(j.remap))
        : el('span', { textContent: '新增職缺或對應關鍵字有改，儲存時會重新匯入信件；以目前的信件來看，沒有投遞會改變職缺對應。' }));
  }
  const payload = () => ({ jobs: S.rules, jobDefs: S.jobDefs, synonyms: S.synonyms, flags: S.flags, recommend: S.recommend, talentPool: S.talentPool });

  async function preview() {
    msg.className = 'msg'; msg.textContent = '試算中…'; result.textContent = '';
    const j = await (await fetch('/api/rules-preview', { method: 'POST', headers: H, body: JSON.stringify(payload()) })).json();
    if (!j.ok) return showErr(j);
    if (!j.changes.length) { msg.textContent = '設定沒有任何變更。'; return; }
    msg.className = 'msg ok'; msg.textContent = '試算結果（尚未儲存）：黃底是人數有變動的地方。';
    if (j.deleted && j.deleted.length) result.append(el('div', { style: BOX + ';background:#fdecec;border-color:#e8a0a0' }, el('b', { textContent: '刪除職缺的影響：' }), changesList(j.deleted)));
    result.append(el('b', { textContent: '修改內容' }), changesList(j.changes), remapBox(j), countsTable(j.before, j.after), talentBox(j.talent), movesBox(j.moves));
  }
  async function refreshOthers() {
    if (window.refreshAfterRules) await window.refreshAfterRules();
    if (window.refreshSearchJobs) await window.refreshSearchJobs();
  }
  function doneMsg(j, what) {
    msg.className = 'msg ok';
    msg.textContent = what + '第 ' + j.version + ' 版，' + (j.reimported ? '已重新匯入信件、重新對應職缺並重新判定' : '判定已重新計算') + '；履歷覆核、週報、履歷資料庫都已更新。舊版已備份，可在下方還原。';
    if (j.note) msg.append(el('div', { className: 'err', textContent: j.note }));
    result.append(el('b', { textContent: '修改內容' }), changesList(j.changes), countsTable(j.before, j.after), talentBox(j.talent), movesBox(j.moves));
  }
  async function save() {
    if (!dirty()) { msg.className = 'msg'; msg.textContent = '設定沒有任何變更。'; return; }
    if (!reason.value.trim()) { msg.className = 'msg err'; msg.textContent = '請填寫修改原因'; reason.focus(); return; }
    msg.className = 'msg'; msg.textContent = '儲存中…（若需要重新匯入信件，會花幾秒鐘）'; result.textContent = '';
    const j = await (await fetch('/api/rules-save', { method: 'POST', headers: H, body: JSON.stringify({ ...payload(), baseVersion: meta.version, reason: reason.value }) })).json();
    if (!j.ok) return showErr(j);
    reason.value = '';
    await load(true);
    doneMsg(j, '已儲存為');
    await refreshOthers();
  }
  function discard() {
    if (!dirty()) return;
    if (!confirm('放棄所有尚未儲存的修改？')) return;
    S = clone(orig); if (!jobDef(job)) job = S.jobDefs[0].code;
    msg.textContent = ''; result.textContent = ''; banner.textContent = ''; renderAll();
  }
  async function restore(h) {
    if (dirty() && !confirm('目前有尚未儲存的修改，還原會一併放棄。繼續？')) return;
    const why = prompt('把設定還原成第 ' + h.fromVersion + ' 版（這次修改之前的樣子）。\n請輸入還原原因（必填）：');
    if (!why || !why.trim()) return;
    msg.className = 'msg'; msg.textContent = '還原中…'; result.textContent = '';
    const j = await (await fetch('/api/rules-restore', { method: 'POST', headers: H, body: JSON.stringify({ backup: h.backup, reason: why }) })).json();
    if (!j.ok) return showErr(j);
    await load(true);
    doneMsg(j, '已還原並儲存為');
    await refreshOthers();
  }
  function renderHistory() {
    hist.textContent = '';
    if (!meta.history.length) { hist.append(el('p', { className: 'dim', textContent: '還沒有從這個畫面修改過設定。' })); return; }
    const tb = el('tbody');
    meta.history.forEach((h) => tb.append(el('tr', {},
      el('td', { textContent: new Date(h.at).toLocaleString('zh-TW', { hour12: false }) }),
      el('td', { textContent: '第 ' + h.fromVersion + ' → ' + h.toVersion + ' 版' + (h.restoredFrom ? '（還原）' : '') + (h.reimported ? '（重新匯入）' : '') }),
      el('td', { textContent: h.reason }),
      el('td', {}, changesList(h.changes), h.talent ? el('div', { className: 'ok', textContent: '人才庫提醒 ' + h.talent.length + ' 位：' + h.talent.map((t) => t.split('：')[1].split('（')[0]).join('、') }) : ''),
      el('td', {}, el('button', { textContent: '還原成第 ' + h.fromVersion + ' 版', onclick: () => restore(h) })))));
    hist.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([14, 11, 25, 36, 14], el('thead', {}, el('tr', {}, ...['時間', '版本', '原因', '修改內容', '還原'].map((t) => el('th', { textContent: t })))), tb))));
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p8 = () => load(false);
})();
