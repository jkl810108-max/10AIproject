// 「人資規則選項」分頁（p13，2026-12-08 依使用者要求新增）：《人資確認問題》中尚未定案的做法做成可切換的選項。
// 預設＝系統原本的做法；人資回覆後在這裡切換。先「試算」看差異（數字前後、受影響的人、給主管的信前後），再填原因「儲存並套用」。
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
  const result = el('div');
  const reason = el('input', { placeholder: '修改原因（必填，例如：人資回覆第 9 題改用工作天）', style: 'min-width:360px' });
  const btnPreview = el('button', { textContent: '試算（不儲存）', onclick: () => preview() });
  const btnSave = el('button', { className: 'primary', textContent: '儲存並套用', onclick: () => save() });
  const btnReset = el('button', { textContent: '放棄修改', onclick: () => { V = JSON.parse(JSON.stringify(meta.values)); result.replaceChildren(); say('', true); render(); } });
  const hist = el('div');
  // 每一組可縮放（2026-12-11 依使用者要求）：預設收合，點標題展開；重畫時以組名保留展開狀態；收合時標題寫出已改的項數
  const OPEN = new Set();
  const sums = new Map(); // 組名 → [summary 元素, 該組的選項]
  const fold = (key, title, ...kids) => {
    const sm = el('summary', { textContent: title });
    const d = el('details', { className: 'filters sfold', style: 'margin-bottom:10px', open: OPEN.has(key) }, sm, ...kids);
    d.addEventListener('toggle', () => { if (d.open) OPEN.add(key); else OPEN.delete(key); });
    return [d, sm];
  };
  const foldAll = (open) => page.querySelectorAll('details.sfold').forEach((d) => { d.open = open; });

  page.append(el('h1', { textContent: '人資規則選項' }),
    el('p', { className: 'msg', textContent: '《人資確認問題》裡還沒定案的做法，系統先用「暫定」做法在跑。每一項列出可以選的做法：標「（原本）」的就是系統目前的做法；人資回覆後在這裡切換。最下方「範本」可以改婉拒信與給主管的信，之後產生的草稿都照範本。先按「試算」看各職缺人數、逾期、推薦、週報與信件會怎麼變，再填原因「儲存並套用」。舊版自動備份、可還原；專員的覆核決定不會被動到。所有選項皆為暫定。' }),
    el('div', { className: 'bar', style: 'margin:6px 0' }, el('button', { textContent: '全部展開', onclick: () => foldAll(true) }), el('button', { textContent: '全部收合', onclick: () => foldAll(false) })),
    msg, body, el('div', { className: 'bar', style: 'margin:12px 0' }, btnPreview, reason, btnSave, btnReset), result,
    fold('hist', '修改紀錄', hist)[0]);

  function optControl(o) {
    const cur = V[o.key];
    if (o.kind === 'text') {
      const box = o.rows > 1 ? el('textarea', { value: str(cur), rows: o.rows, style: 'width:100%;font-family:inherit' }) : el('input', { value: str(cur), style: 'width:100%' });
      box.oninput = () => { V[o.key] = box.value; mark(); };
      const back = el('button', { textContent: '改回原本的範本', onclick: () => { V[o.key] = meta.defaults[o.key]; box.value = str(V[o.key]); mark(); } });
      return el('div', {}, box, el('div', { className: 'bar', style: 'margin-top:4px' }, el('span', { className: 'dim', textContent: '可用的代入欄位：' + (o.vars || []).map((x) => '{' + x + '}').join('、') }), back));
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
    for (const [g, [sm, opts]] of sums) { const n = opts.filter((o) => !same(V[o.key], meta.values[o.key])).length; sm.textContent = g + (n ? '　（已改 ' + n + ' 項，尚未儲存）' : ''); }
  }

  function render() {
    marks.length = 0; sums.clear();
    const groups = [...new Set(meta.options.map((o) => o.group))];
    body.replaceChildren(...groups.map((g) => {
      const rows = meta.options.filter((o) => o.group === g).map((o) => {
        const m = el('span', { className: 'warn' });
        marks.push([o, m]);
        const isDefault = same(meta.values[o.key], meta.defaults[o.key]);
        const info = [el('b', { textContent: o.label }), o.help ? el('div', { className: 'dim', textContent: o.help }) : '', isDefault ? '' : el('div', { className: 'dim', textContent: o.kind === 'text' ? '目前已不是原本的範本' : '目前已不是原本的做法' })];
        // 範本：說明在上、輸入框占滿整列
        if (o.kind === 'text') return el('tr', {}, el('td', { colSpan: 2 }, ...info, ' ', m, optControl(o)));
        return el('tr', {}, el('td', {}, ...info), el('td', {}, optControl(o), ' ', m));
      });
      const [d, sm] = fold(g, g,
        el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([45, 55], meta.options.filter((o) => o.group === g).every((o) => o.kind === 'text') ? '' : el('thead', {}, el('tr', {}, ...['項目', '做法'].map((t) => el('th', { textContent: t })))), el('tbody', {}, ...rows))));
      sums.set(g, [sm, meta.options.filter((o) => o.group === g)]);
      return d;
    }), fold('linked', '已在「評分條件設定」可以切換的相關做法',
      el('p', { className: 'dim', textContent: '下列做法屬於評分條件或旗標的設定，請到「評分條件設定」修改（避免同一個設定有兩個地方能改）。' }),
      el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([45, 55], el('tbody', {}, ...meta.linked.map((l) => el('tr', {}, el('td', { textContent: l.label }), el('td', { textContent: l.value })))))),
      el('button', { textContent: '到評分條件設定', onclick: () => window.showPage('p8') }))[0]);
    mark();
  }

  function renderHistory() {
    if (!meta.history.length) { hist.replaceChildren(el('p', { className: 'dim', textContent: '還沒有修改紀錄（目前全部是原本的做法）。' })); return; }
    hist.replaceChildren(window.fit8(el('div', { className: 'wrap' }, window.fxTable([16, 14, 50, 20], el('thead', {}, el('tr', {}, ...['時間', '版本', '修改內容與原因', ''].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...meta.history.map((h) => el('tr', {}, el('td', { textContent: h.at.slice(0, 16).replace('T', ' ') }), el('td', { textContent: '第 ' + h.fromVersion + ' → ' + h.toVersion + ' 版' + (h.restoredFrom ? '（還原）' : '') }),
        el('td', {}, ...h.changes.map((c) => el('div', { textContent: c })), el('div', { className: 'dim', textContent: '原因：' + h.reason })),
        el('td', {}, el('button', { textContent: '還原成第 ' + h.fromVersion + ' 版', onclick: () => restore(h) })))))))));
  }

  function showResult(j) {
    const changed = (r) => r.before !== r.after;
    const sections = [...new Set(j.rows.map((r) => r.section))];
    const cnt = j.rows.filter(changed).length;
    const tbl = el('tbody', {}, ...sections.flatMap((s) => [el('tr', {}, el('th', { colSpan: 3, textContent: s, style: 'background:#eef3f9;color:#222;text-align:left' })),
      ...j.rows.filter((r) => r.section === s).map((r) => el('tr', {}, el('td', { textContent: r.label }), el('td', { textContent: r.before }), el('td', { textContent: r.after, style: changed(r) ? 'font-weight:bold;color:#b00020' : '' })))]));
    const list = (title, items) => {
      const b = el('button', { textContent: title + '（' + items.length + '）', disabled: !items.length });
      return items.length ? window.popOn(b, () => [el('div', {}, ...items.map((t) => el('div', { textContent: t })))], true) : b;
    };
    const pre = (t) => el('pre', { className: 'mailtext', style: 'white-space:pre-wrap;margin:0', textContent: t });
    const NL = String.fromCharCode(10);
    const rj = (x) => '主旨：' + x.subject + NL + NL + x.body;
    const rejChanged = rj(j.reject.before) !== rj(j.reject.after);
    result.replaceChildren(el('div', { className: 'filters' },
      el('h2', { textContent: '試算結果（尚未儲存）' }),
      el('div', {}, ...j.changes.map((c) => el('div', { textContent: '・' + c }))),
      el('p', { className: 'dim', textContent: cnt ? '有變動的數字以紅色粗體標出（共 ' + cnt + ' 項）。' : '這些選項目前不會改變下表的數字（例如目前沒有符合條件的履歷，或只改了範本、主管名單、提醒），但之後會依新做法產生。' }),
      j.reimport ? el('p', { className: 'msg', textContent: '這次修改包含年資計算的選項：儲存時會從專案內的信件副本重新匯入（履歷資料庫的正職年資與提醒跟著更新；人工覆核、修正、垃圾桶等都不會被動到）。下表的判定已依新做法試算。' }) : '',
      el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([28, 36, 36], el('thead', {}, el('tr', {}, ...['項目', '目前', '試算後'].map((t) => el('th', { textContent: t })))), tbl)),
      el('h2', { textContent: '受影響的人（含姓名，只在專員畫面）' }),
      el('div', { className: 'bar' }, list('判定狀態或名次有變動', j.affected.judge), list('逾期有變動', j.affected.overdue), list('跨職缺推薦有變動', j.affected.recommend)),
      el('h2', { textContent: '給主管的信（草稿）前後對照' }),
      el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
        el('div', {}, el('b', { textContent: '目前' }), pre(j.mail.before)),
        el('div', {}, el('b', { textContent: '試算後' }), pre(j.mail.after))),
      rejChanged ? el('h2', { textContent: '婉拒信草稿前後對照（範例：虛構姓名）' }) : '',
      rejChanged ? el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
        el('div', {}, el('b', { textContent: '目前' }), pre(rj(j.reject.before))),
        el('div', {}, el('b', { textContent: '試算後' }), pre(rj(j.reject.after)))) : ''));
  }

  async function preview() {
    btnPreview.disabled = true;
    try {
      const j = await (await fetch('/api/policy-preview', { method: 'POST', headers: H, body: JSON.stringify({ values: V }) })).json();
      if (!j.ok) { say(j.error, false); return; }
      say(j.changes.length ? '已試算，尚未儲存。' : '選項沒有變更（以下是目前的數字）。', true);
      showResult(j);
    } finally { btnPreview.disabled = false; }
  }

  async function after(j, text) {
    say(text, true);
    result.replaceChildren();
    reason.value = '';
    await load();
    if (window.resetReportDefaults) window.resetReportDefaults(); // 週報頁改回讀新存的指標、樣本數、逾期天數
    if (window.loadPolicyValues) await window.loadPolicyValues(); // 履歷覆核（理由必填、主管名單欄位）讀新的選項
    if (window.refreshAfterRules) await window.refreshAfterRules();
  }

  async function save() {
    if (!reason.value.trim()) { say('請寫修改原因', false); return; }
    btnSave.disabled = true;
    try {
      const j = await (await fetch('/api/policy-save', { method: 'POST', headers: H, body: JSON.stringify({ values: V, reason: reason.value, baseVersion: meta.version }) })).json();
      if (!j.ok) { say(j.error, false); return; }
      await after(j, '已儲存為第 ' + j.version + ' 版並套用' + (j.reimported ? '，已從信件副本重新匯入' : j.rescored ? '，判定已重新計算' : '') + '：' + j.changes.join('；'));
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
