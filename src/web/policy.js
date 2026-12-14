// 「人資規則選項」分頁（p13，2026-12-08 依使用者要求新增）：《人資確認問題》中尚未定案的做法做成可切換的選項。
// 預設＝系統原本的做法；人資回覆後在這裡切換。填備註後「儲存」，或「取消」放棄修改（2026-12-14 依使用者要求，版面同評分條件設定；畫面不再有試算）。
// 已在「評分條件設定」可以切換的做法只顯示目前值與連結，不在這裡重複提供修改。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const page = $('#p13');
  let meta = null, V = null;

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const msg = el('div', { className: 'msg' });
  const say = (t, ok) => { msg.textContent = t; msg.className = 'msg ' + (ok ? 'ok' : 'err'); };
  const body = el('div');
  const reason = el('input', { ariaLabel: '備註', style: 'flex:1;min-width:0;box-sizing:border-box' });
  const btnSave = el('button', { className: 'primary', style: 'white-space:nowrap', textContent: '儲存', onclick: () => save() });
  const btnReset = el('button', { style: 'white-space:nowrap', textContent: '取消', title: '放棄尚未儲存的修改', onclick: () => { V = JSON.parse(JSON.stringify(meta.values)); reason.value = ''; say('', true); render(); } });
  const hist = el('div');
  // 依類型分頁（2026-12-14 依使用者要求）：上方按鈕切換類型，每一組是一張卡片；不在清單裡的組歸到最後一類
  const CATS = [
    ['履歷判定', ['判定細節', '年資計算', '旗標', '投遞時間']],
    ['覆核與推薦', ['逾期與回覆', '覆核與主管名單', '跨職缺推薦']],
    ['週報與管道', ['週報與管道']],
    ['信件範本', ['範本']],
    ['個資與系統', ['個資', '保存與再聯絡', '打開系統時的提醒']],
  ];
  const catOf = (g) => { const i = CATS.findIndex(([, gs]) => gs.includes(g)); return i < 0 ? CATS.length - 1 : i; };
  let cur = 0;
  const OPEN = new Set(); // 重畫時保留展開狀態（修改紀錄、各範本）
  const catBar = el('div', { className: 'bar', style: 'margin:6px 0 10px' });
  const sums = []; // [類型按鈕, 類型名稱, 該類型的選項]
  const fold = (key, title, ...kids) => {
    const sm = el('summary', { textContent: title });
    const d = el('details', { className: 'filters sfold', style: 'margin-bottom:10px', open: OPEN.has(key) }, sm, ...kids);
    d.addEventListener('toggle', () => { if (d.open) OPEN.add(key); else OPEN.delete(key); });
    return [d, sm];
  };

  page.append(el('h1', { textContent: '人資規則選項' }),
    catBar, body,
    el('fieldset', { className: 'ops' }, el('legend', { textContent: '儲存' }),
      el('div', { style: 'display:flex;gap:10px;align-items:center;margin:4px 0 8px' }, el('span', { style: 'white-space:nowrap', textContent: '備註（必填）' }), reason, btnSave, btnReset),
      msg),
    fold('hist', '修改紀錄', hist)[0]);

  function optControl(o) {
    const cur = V[o.key];
    if (o.kind === 'text') {
      const box = o.rows > 1 ? el('textarea', { value: str(cur), rows: o.rows, style: 'width:100%;font-family:inherit' }) : el('input', { value: str(cur), style: 'width:100%' });
      box.oninput = () => { V[o.key] = box.value; mark(); };
      const back = el('button', { textContent: '改回原本的範本', onclick: () => { V[o.key] = meta.defaults[o.key]; box.value = str(V[o.key]); mark(); } });
      return el('div', {}, box, el('div', { className: 'bar', style: 'margin-top:4px' }, back));
    }
    if (o.kind === 'number') {
      const inp = el('input', { type: 'number', min: o.min, max: o.max, value: str(cur), style: 'width:80px', oninput: () => { V[o.key] = inp.value === '' ? '' : Number(inp.value); mark(); } });
      return inp;
    }
    if (o.kind === 'quota') {
      return el('div', { className: 'bar', style: 'flex-wrap:wrap;gap:6px 14px' }, ...meta.jobs.map((j) => {
        const inp = el('input', { type: 'number', min: 1, max: 999, value: str(cur[j.code]), placeholder: '未設定', style: 'width:70px', oninput: () => { if (inp.value === '') delete V.quota[j.code]; else V.quota[j.code] = Number(inp.value); mark(); } });
        return el('label', {}, j.title + (j.closed ? '（已關閉）' : '') + ' ', inp, ' 人');
      }));
    }
    const sel = el('select', { onchange: () => { const s = sel.value; V[o.key] = o.key === 'maxPerPerson' ? (s === '' ? null : Number(s)) : o.numeric ? Number(s) : s === 'true' ? true : s === 'false' ? false : s; mark(); } },
      ...o.choices.map(([v, t], i) => new Option(t + (str(meta.defaults[o.key]) === v ? '（原本）' : ''), v)));
    sel.value = str(cur);
    return sel;
  }

  const marks = [];
  function mark() {
    for (const [o, m] of marks) m.textContent = same(V[o.key], meta.values[o.key]) ? '' : '已改（尚未儲存）';
    for (const [b, name, opts] of sums) { const n = opts.filter((o) => !same(V[o.key], meta.values[o.key])).length; b.textContent = name + (n ? '（已改 ' + n + '）' : ''); }
  }

  function render() {
    marks.length = 0; sums.length = 0;
    const groups = [...new Set(meta.options.map((o) => o.group))];
    const optRow = (o) => {
      const m = el('span', { className: 'ptag' });
      marks.push([o, m]);
      const changedNote = same(meta.values[o.key], meta.defaults[o.key]) ? '' : el('div', { className: 'dim', style: 'font-size:12px', textContent: o.kind === 'text' ? '目前已不是原本的範本' : '目前已不是原本的做法' });
      // 範本：一個範本一個收合區，輸入框占滿整列
      if (o.kind === 'text') return el('div', {}, fold('t:' + o.key, o.label, changedNote, optControl(o))[0], m);
      return el('div', { className: 'prow' }, el('div', {}, el('div', { textContent: o.label }), changedNote), el('div', {}, optControl(o), ' ', m));
    };
    const card = (title, ...kids) => el('section', { className: 'pcard' }, el('h2', { textContent: title }), ...kids);
    const panes = CATS.map(() => []);
    for (const g of groups) panes[catOf(g)].push(card(g, ...meta.options.filter((o) => o.group === g).map(optRow)));
    panes[0].push(card('已在「評分條件設定」可以切換的相關做法',
      ...meta.linked.map((l) => el('div', { className: 'prow' }, el('div', { textContent: l.label }), el('div', { textContent: l.value }))),
      el('button', { textContent: '到評分條件設定', style: 'margin-top:8px', onclick: () => window.showPage('p8') })));
    const views = panes.map((cards) => el('div', {}, ...cards));
    const show = (i) => { cur = i; views.forEach((v, k) => { v.hidden = k !== i; }); sums.forEach(([b], k) => { b.classList.toggle('primary', k === i); b.setAttribute('aria-pressed', String(k === i)); }); };
    CATS.forEach(([name], i) => sums.push([el('button', { type: 'button', onclick: () => show(i) }), name, meta.options.filter((o) => catOf(o.group) === i)]));
    catBar.replaceChildren(...sums.map(([b]) => b));
    body.replaceChildren(...views);
    mark();
    show(cur);
  }

  function renderHistory() {
    if (!meta.history.length) { hist.replaceChildren(el('p', { className: 'dim', textContent: '還沒有修改紀錄（目前全部是原本的做法）。' })); return; }
    hist.replaceChildren(window.fit8(el('div', { className: 'wrap' }, window.fxTable([16, 14, 50, 20], el('thead', {}, el('tr', {}, ...['時間', '版本', '修改內容與原因', ''].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...meta.history.map((h) => el('tr', {}, el('td', { textContent: h.at.slice(0, 16).replace('T', ' ') }), el('td', { textContent: '第 ' + h.fromVersion + ' → ' + h.toVersion + ' 版' + (h.restoredFrom ? '（還原）' : '') }),
        el('td', {}, ...h.changes.map((c) => el('div', { textContent: c })), el('div', { className: 'dim', textContent: '原因：' + h.reason })),
        el('td', {}, el('button', { textContent: '還原成第 ' + h.fromVersion + ' 版', onclick: () => restore(h) })))))))));
  }

  async function after(j, text) {
    say(text, true);
    reason.value = '';
    await load();
    if (window.resetReportDefaults) window.resetReportDefaults(); // 週報頁改回讀新存的指標、樣本數、逾期天數
    if (window.loadPolicyValues) await window.loadPolicyValues(); // 履歷覆核（理由必填、主管名單欄位）讀新的選項
    if (window.refreshAfterRules) await window.refreshAfterRules();
  }

  async function save() {
    if (!reason.value.trim()) { say('請填寫備註', false); reason.focus(); return; }
    btnSave.disabled = true;
    try {
      const j = await (await fetch('/api/policy-save', { method: 'POST', headers: H, body: JSON.stringify({ values: V, reason: reason.value, baseVersion: meta.version }) })).json();
      if (!j.ok) { say(j.error, false); return; }
      await after(j, '已儲存並套用' + (j.reimported ? '，已從信件副本重新匯入' : j.rescored ? '，判定已重新計算' : '') + '：' + j.changes.join('；'));
    } finally { btnSave.disabled = false; }
  }

  async function restore(h) {
    const why = prompt('把選項還原成第 ' + h.fromVersion + ' 版（這次修改之前的樣子）。' + String.fromCharCode(10) + '請輸入還原原因（必填）：');
    if (why === null) return;
    const j = await (await fetch('/api/policy-restore', { method: 'POST', headers: H, body: JSON.stringify({ backup: h.backup, reason: why }) })).json();
    if (!j.ok) { say(j.error, false); return; }
    await after(j, '已還原成第 ' + h.fromVersion + ' 版的選項（存為第 ' + j.version + ' 版）。');
  }

  async function load() {
    meta = await (await fetch('/api/policy')).json();
    V = JSON.parse(JSON.stringify(meta.values));
    render();
    renderHistory();
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p13 = () => { if (!meta || !(V && !same(V, meta.values))) load(); };
})();
