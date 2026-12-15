// 「規則設定」分頁（p13，2026-12-08 依使用者要求新增）：規則決定紀錄（readme.md 第二篇第三章）中尚未定案的做法做成可切換的選項。
// 預設＝系統原本的做法；人資回覆後在這裡切換。填備註後「儲存」，或「取消」放棄修改（2026-12-14 依使用者要求，版面同評分設定；畫面不再有試算）。
// 已在「評分設定」可以切換的做法只顯示目前值與連結，不在這裡重複提供修改。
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
  let tpl = 0; // 信件範本目前看的子分頁，重畫時保留
  const catBar = el('div', { className: 'bar subtabs', style: 'margin:6px 0 10px' });
  const sums = []; // [類型按鈕, 類型名稱, 該類型的選項]

  page.append(el('h1', { textContent: '規則設定' }),
    catBar, body,
    el('fieldset', { className: 'ops' }, el('legend', { textContent: '儲存' }),
      el('div', { style: 'display:flex;gap:10px;align-items:center;margin:4px 0 8px' }, el('span', { style: 'white-space:nowrap', textContent: '備註（必填）' }), reason, btnSave, btnReset),
      msg));

  // 下拉選項不顯示註解（2026-12-14 依使用者要求）：拿掉全形括號的說明；開頭的括號是算式，保留。完整說明在 Q&A。
  const plain = (t) => { let x = t, y; do { y = x; x = y.replace(/(.)（[^（）]*）/g, '$1'); } while (x !== y); return x.trim(); };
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
      ...o.choices.map(([v, t], i) => new Option(plain(t), v)));
    sel.value = str(cur);
    return sel;
  }

  const marks = [];
  // 同一封信的主旨與內文合成一個收合區（2026-12-14 依使用者要求）
  const LETTERS = [['rejectSubject', 'rejectBody', '婉拒信範本'], ['interviewSubject', 'interviewBody', '面試信範本'], ['backupSubject', 'backupBody', '備取信範本']];
  function mark() {
    for (const [o, m] of marks) m.textContent = same(V[o.key], meta.values[o.key]) ? '' : '已改（尚未儲存）';
    for (const [b, name, opts] of sums) { const n = opts.filter((o) => !same(V[o.key], meta.values[o.key])).length; b.textContent = name + (n ? '（已改 ' + n + '）' : ''); }
  }

  const hist = el('div');
  function render() {
    marks.length = 0; sums.length = 0;
    const groups = [...new Set(meta.options.map((o) => o.group))];
    const optRow = (o) => {
      const m = el('span', { className: 'ptag' });
      marks.push([o, m]);
      const changedNote = same(meta.values[o.key], meta.defaults[o.key]) ? '' : el('div', { className: 'dim', style: 'font-size:12px', textContent: o.kind === 'text' ? '目前已不是原本的範本' : '目前已不是原本的做法' });
      // 範本：一個範本一個子分頁（回傳 [分頁名稱, 內容]），輸入框占滿整列
      if (o.kind === 'text') return [plain(o.label), el('div', {}, changedNote, optControl(o), m)];
      return el('div', { className: 'prow' }, el('div', {}, el('div', { textContent: o.label }), changedNote), el('div', {}, optControl(o), ' ', m));
    };
    const letterRow = ([subKey, bodyKey, title]) => {
      const parts = [subKey, bodyKey].map((k) => meta.options.find((o) => o.key === k));
      const inputs = parts.map((o, i) => {
        const box = el(i ? 'textarea' : 'input', { value: str(V[o.key]), style: 'width:100%;box-sizing:border-box;font-family:inherit' });
        if (i) box.rows = o.rows;
        box.oninput = () => { V[o.key] = box.value; mark(); };
        return box;
      });
      const back = el('button', { textContent: '改回原本的範本', onclick: () => parts.forEach((o, i) => { V[o.key] = meta.defaults[o.key]; inputs[i].value = str(V[o.key]); mark(); }) });
      // AI 輔助（2026-12-15）：依專員的要求產生這封信的範本草稿；只列出來，按「套用」才放進上面的欄位，仍要按「儲存」才生效
      const kind = { rejectSubject: 'reject', interviewSubject: 'interview', backupSubject: 'backup' }[subKey];
      const aiOut = el('div');
      const aiB = window.aiBtn('template-draft', 'AI 依需求產生草稿', async (bt) => {
        const note = await askText('想要什麼語氣或重點？（可留白；AI 會參考上面目前的範本改寫）');
        if (note === null) return;
        const x = await window.aiCall('template-draft', { kind, note, subject: V[subKey], body: V[bodyKey] }, bt);
        if (!x.ok) return;
        aiOut.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 產生的草稿（只是建議；套用後仍要按「儲存」才會生效，請自己確認沒有替公司做承諾）'),
          el('div', { style: 'margin-top:4px' }, el('b', { textContent: '主旨：' }), x.result.subject),
          el('pre', { style: 'white-space:pre-wrap;font:inherit;margin:4px 0', textContent: x.result.body }),
          el('button', { type: 'button', textContent: '套用到上面的範本', onclick: () => { V[subKey] = x.result.subject; V[bodyKey] = x.result.body; inputs[0].value = x.result.subject; inputs[1].value = x.result.body; mark(); aiOut.replaceChildren(); } })));
      });
      const changed = parts.some((o) => !same(meta.values[o.key], meta.defaults[o.key]));
      return [title, el('div', {},
        changed ? el('div', { className: 'dim', style: 'font-size:12px', textContent: '目前已不是原本的範本' }) : '',
        ...parts.flatMap((o, i) => { const m = el('span', { className: 'ptag' }); marks.push([o, m]); return [el('div', { style: 'margin-top:6px' }, i ? '內文 ' : '主旨 ', m), inputs[i]]; }),
        el('div', { className: 'bar', style: 'margin-top:4px' }, back, aiB), aiOut)];
    };
    const rowsOf = (opts) => opts.filter((o) => !LETTERS.some(([, b]) => b === o.key)).map((o) => { const l = LETTERS.find(([a]) => a === o.key); return l ? letterRow(l) : optRow(o); });
    // 信件範本用底線子分頁切換（2026-12-14 依使用者要求）
    const tplCard = (items) => {
      const btns = items.map(([name], i) => el('button', { type: 'button', textContent: name, 'data-ai': /^(婉拒信|面試信|備取信)範本$/.test(name) ? 'template-draft' : undefined, onclick: () => pick(i) }));
      const pick = (i) => { tpl = i; items.forEach(([, v], k) => { v.hidden = k !== i; btns[k].classList.toggle('primary', k === i); btns[k].setAttribute('aria-pressed', String(k === i)); }); };
      pick(tpl < items.length ? tpl : 0);
      return el('section', { className: 'pcard' }, el('div', { className: 'bar subtabs' }, ...btns), ...items.map(([, v]) => v));
    };
    const card = (title, ...kids) => el('section', { className: 'pcard' }, el('h2', { textContent: title }), ...kids);
    const panes = CATS.map(() => []);
    for (const g of groups) panes[catOf(g)].push(g === '範本' ? tplCard(rowsOf(meta.options.filter((o) => o.group === g))) : card(g, ...rowsOf(meta.options.filter((o) => o.group === g))));
    panes[0].push(card('已在「評分設定」可以切換的相關做法',
      ...meta.linked.map((l) => el('div', { className: 'prow' }, el('div', { textContent: l.label }), el('div', { textContent: l.value }))),
      el('button', { textContent: '到評分設定', style: 'margin-top:8px', onclick: () => window.showPage('p8') })));
    const views = panes.map((cards) => el('div', {}, ...cards));
    const show = (i) => { cur = i; views.forEach((v, k) => { v.hidden = k !== i; }); sums.forEach(([b], k) => { b.classList.toggle('primary', k === i); b.setAttribute('aria-pressed', String(k === i)); }); };
    CATS.forEach(([name], i) => sums.push([el('button', { type: 'button', 'data-ai': name === '信件範本' ? 'template-draft' : undefined, onclick: () => show(i) }), name, meta.options.filter((o) => catOf(o.group) === i)]));
    catBar.replaceChildren(...sums.map(([b]) => b));
    body.replaceChildren(...views);
    mark();
    show(cur);
  }

  // 修改紀錄顯示在「操作紀錄」分頁（2026-12-14 依使用者要求）：不顯示版本號、沒有還原按鈕
  window.showPolicyHistory = async (box) => { if (!meta) await load(); renderHistory(); box.replaceChildren(hist); };
  function renderHistory() {
    if (!meta.history.length) { hist.replaceChildren(el('p', { className: 'dim', textContent: '還沒有修改紀錄（目前全部是原本的做法）。' })); return; }
    hist.replaceChildren(window.fit8(el('div', { className: 'wrap' }, window.fxTable([20, 80], el('thead', {}, el('tr', {}, ...['時間', '修改內容與原因'].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...meta.history.map((h) => el('tr', {}, el('td', { textContent: h.at.slice(0, 16).replace('T', ' ') }),
        el('td', {}, ...h.changes.map((c) => el('div', { textContent: c })), el('div', { className: 'dim', textContent: '原因：' + h.reason })))))))));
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
      await after(j, '已儲存' + (j.reimported ? '，已從信件副本重新匯入' : j.rescored ? '，判定已重新計算' : '') + '；履歷覆核、週報、履歷資料庫都已更新。');
    } finally { btnSave.disabled = false; }
  }

  async function load() {
    meta = await (await fetch('/api/policy')).json();
    V = JSON.parse(JSON.stringify(meta.values));
    render();
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p13 = () => { if (!meta || !(V && !same(V, meta.values))) load(); };
})();
