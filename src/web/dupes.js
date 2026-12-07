// 「重複與修正」分頁：疑似重複（由您確認才合併）、已做的判定（可取消）、紀錄；以及人工修正履歷欄位。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const LV = { high: '高度疑似', medium: '疑似', name_only: '僅姓名相同（可能是不同人）' };
  const TH = 'background:#eef3f9;color:#222;text-align:left;width:170px';
  const COLOR = { high: '#b00020', medium: '#a15c00', name_only: '#555' };

  const page = $('#p6');
  const msg = el('div', { id: 'p6msg', className: 'msg' });
  const dupBox = el('div', { id: 'p6dup' });
  const fixBox = el('div', { id: 'p6fix' });
  page.append(el('h2', { textContent: '重複與修正（疑似重複、人工修正欄位）' }),
    el('p', { className: 'msg', textContent: '系統只「建議」，不會替您合併，也不會只因姓名相同就判定同一人。合併、不是同一人、修正都會留下紀錄、可復原，重新匯入不會被覆蓋。' }), msg, dupBox, fixBox);

  function say(t, ok) { msg.textContent = t; msg.className = 'msg ' + (ok ? 'ok' : 'err'); }
  async function post(url, body) {
    const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body) });
    const j = await r.json();
    say(j.ok ? j.message : j.error, !!j.ok);
    if (j.ok && j.rebuilt) refreshOthers();
    return j;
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
    dupBox.append(el('h2', { textContent: `疑似重複（需要您確認）：${main.length} 組` }));
    if (!main.length) dupBox.append(el('p', { className: 'dim', textContent: '沒有「姓名加上學歷或經歷相同」的疑似重複。電話或 Email 相同的人，系統已自動合併（同職缺）。' }));
    main.forEach((x) => dupBox.append(card(x)));
    dupBox.append(el('details', {}, el('summary', { textContent: `僅姓名相同、其他都不同：${weak.length} 組（多半是不同人，需要時才看）` }), ...weak.map(card)));

    dupBox.append(el('h2', { textContent: '您已做的判定（可取消）' }));
    dupBox.append(el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([15, 25, 25, 15, 12, 8], el('thead', {}, el('tr', {}, ...['判定', '履歷 A', '履歷 B', '備註', '時間', ''].map((t) => el('th', { textContent: t })))),
      el('tbody', {}, ...(j.decisions.length ? j.decisions.map((d) => el('tr', {}, el('td', { textContent: d.decision === 'same' ? '同一人（已合併）' : '不是同一人' }), el('td', { textContent: d.a }), el('td', { textContent: d.b }), el('td', { textContent: d.note }), el('td', { textContent: d.decidedAt }),
        el('td', {}, el('button', { textContent: d.decision === 'same' ? '取消合併' : '撤銷', onclick: async () => { if ((await post('/api/dup-action', { action: 'undo', id: d.id })).ok) load(); } })))) : [el('tr', {}, el('td', { colSpan: 6, textContent: '還沒有人工判定' }))])))));
    dupBox.append(el('details', {}, el('summary', { textContent: '處理紀錄（合併、取消、判定、撤銷）' }), el('div', {}, ...j.log.map((l) => el('div', { className: 'dim', textContent: `${l.at}　${l.label}：${l.a} ／ ${l.b}${l.note ? '（' + l.note + '）' : ''}` })))));
    renderFix(j.fixLog);
  }

  // ---------------------------------------------------------------- 人工修正
  const q = el('input', { placeholder: '姓名、電話或 Email', style: 'width:220px', onkeydown: (e) => { if (e.key === 'Enter') search(); } });
  const results = el('div');
  let logBox = el('div');
  function renderFix(fixLog) {
    fixBox.replaceChildren(el('h2', { textContent: '修正履歷欄位' }),
      el('p', { className: 'msg', textContent: '解析錯了或履歷資料有誤時，可以逐欄修正。修正時一定要寫原因；系統會顯示原值，清空後按「還原」即回到系統值。' }),
      el('div', { className: 'bar' }, q, el('button', { textContent: '搜尋', onclick: search })), results,
      el('details', {}, el('summary', { textContent: '修正紀錄（修改前後的值與原因）' }), el('div', {}, ...fixLog.map((l) => el('div', { className: 'dim', textContent: `${l.at}　${l.name}｜${l.field}：「${l.oldValue}」→「${l.newValue}」（${l.reason}）` })))));
  }
  async function search() {
    const list = await (await fetch('/api/fix?q=' + encodeURIComponent(q.value))).json();
    results.replaceChildren(...(list.length ? list : []).map((t) => target(t)));
    if (!list.length) results.append(el('p', { className: 'dim', textContent: '找不到符合的履歷' }));
  }
  function save(t, field, getVal, reason, restore) {
    return async () => {
      const j = await post('/api/fix', { sha: t.sha, field, value: restore ? '' : getVal(), reason: reason.value });
      if (j.ok) { await load(); search(); }
    };
  }
  function target(t) {
    const rows = t.fields.map((f) => {
      const inp = el('input', { value: f.value, style: 'width:240px' });
      const why = el('input', { placeholder: '修正原因', style: 'width:200px' });
      return el('tr', {}, el('th', { textContent: f.label, style: TH }), el('td', {}, inp, f.original !== null ? el('div', { className: 'warn', textContent: '系統原值：' + (f.original || '（空）') }) : ''),
        el('td', {}, why), el('td', {}, el('button', { style: 'white-space:nowrap', textContent: '儲存', onclick: save(t, f.field, () => inp.value, why, false) }), f.original !== null ? el('button', { style: 'white-space:nowrap', textContent: '還原', onclick: save(t, f.field, null, why, true) }) : ''));
    });
    const exps = t.experiences.map((x) => {
      const sel = el('select', {}, ...['正職', '兼職', '實習', '接案/自由工作'].map((v) => new Option(v, v)));
      sel.value = x.type;
      const why = el('input', { placeholder: '修正原因', style: 'width:200px' });
      return el('tr', {}, el('th', { textContent: `第 ${x.index + 1} 段：${x.company}／${x.title}（${x.period}）`, style: TH }), el('td', {}, sel, x.original !== null ? el('div', { className: 'warn', textContent: '系統原判：' + x.original }) : ''),
        el('td', {}, why), el('td', {}, el('button', { style: 'white-space:nowrap', textContent: '儲存', onclick: save(t, `exp:${x.index}:type`, () => sel.value, why, false) }), x.original !== null ? el('button', { style: 'white-space:nowrap', textContent: '還原', onclick: save(t, `exp:${x.index}:type`, null, why, true) }) : ''));
    });
    return el('details', { className: 'filters', style: 'margin-bottom:8px' }, el('summary', { textContent: `${t.name}｜${window.jobName(t.jobCode)}｜${t.channel}｜${t.receivedAt.slice(0, 16).replace('T', ' ')}` }),
      el('div', { className: 'wrap', style: 'max-height:none' }, el('table', {}, el('tbody', {}, ...rows, el('tr', {}, el('th', { colSpan: 4, textContent: '每段經歷的工作性質（只有「正職」才計入正職年資）', style: TH })), ...exps))));
  }

  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p6 = load;
})();
