// 人才庫轉介（2026-12-10 依使用者要求）：從「履歷覆核」的人才庫、「進階搜尋」的結果打開。
// 1) 選要詢問的職缺 → 產生「詢問意願」信件草稿（只能複製，系統不寄信）
// 2) 對方同意後填理由 → 「建立應徵紀錄」：為這個人新增該職缺的應徵（管道：人才庫轉介），照一般規則判定；原職缺的覆核紀錄保留。
// 這是要填寫的表單，所以用對話框（點到別處不會關掉、填的內容不會不見），不用 popOn。
(function () {
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) { if (a === 'style' && typeof v === 'object') Object.assign(e.style, v); else e[a] = v; } e.append(...k); return e; };
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  document.head.append(el('style', { textContent: [
    'dialog.xfer{border:1px solid var(--line,#cbded2);border-radius:10px;padding:16px 18px;max-width:620px;width:calc(100% - 40px);background:var(--paper,#fbfdf9)}',
    'dialog.xfer::backdrop{background:rgba(23,60,47,.35)}',
    'dialog.xfer h3{margin:0 0 8px}',
    'dialog.xfer label{display:block;margin:8px 0 2px;font-size:13px;color:var(--muted,#4c6658)}',
    'dialog.xfer textarea{width:100%;box-sizing:border-box;font:inherit}',
    'dialog.xfer .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}',
    'dialog.xfer fieldset{border:1px solid var(--line,#cbded2);border-radius:8px;margin:10px 0 0;padding:6px 12px 10px}',
  ].join('\n') }));

  // key＝此人任一個候選人鍵；job＝預設的目標職缺；applied＝此人已應徵的職缺代碼（不能再轉介）
  window.openTransfer = function ({ key, name, job, applied }) {
    const have = new Set(applied || []);
    const jobs = Object.entries(window.jobNames || {}).filter(([c]) => !have.has(c));
    const dlg = el('dialog', { className: 'xfer' });
    const close = () => { dlg.close(); dlg.remove(); };
    if (!jobs.length) {
      dlg.append(el('h3', { textContent: name + '｜人才庫轉介' }), el('p', { textContent: '這個人已經應徵過所有職缺。' }), el('div', { className: 'row' }, el('button', { type: 'button', textContent: '關閉', onclick: close })));
      document.body.append(dlg); dlg.showModal(); return;
    }
    const sel = el('select', {}, ...jobs.map(([c, t]) => new Option(t, c)));
    sel.value = jobs.some(([c]) => c === job) ? job : jobs[0][0];
    const draft = el('textarea', { rows: 9, readOnly: true, placeholder: '按「產生詢問意願草稿」' });
    const to = el('div', { className: 'dim' });
    const dmsg = el('span', { className: 'msg' });
    const date = el('input', { type: 'date' });
    const reason = el('input', { placeholder: '例如：已電話確認有意願應徵', style: 'width:100%;box-sizing:border-box' });
    const msg = el('div', { className: 'msg' });
    async function mkDraft() {
      dmsg.textContent = '';
      const r = await (await fetch('/api/inquiry-draft?key=' + encodeURIComponent(key) + '&job=' + encodeURIComponent(sel.value))).json();
      if (!r.ok) { dmsg.className = 'msg err'; dmsg.textContent = r.error; return; }
      draft.value = r.text; to.textContent = r.to ? '收件人：' + r.to : '履歷上沒有 Email，請改用電話聯絡。';
    }
    async function copy() {
      if (!draft.value) await mkDraft();
      try { await navigator.clipboard.writeText(draft.value); dmsg.className = 'msg ok'; dmsg.textContent = '已複製，請貼到您的信箱自己寄出。'; } catch (e) { draft.select(); dmsg.className = 'msg err'; dmsg.textContent = '無法自動複製，已選取文字，請按 Ctrl+C。'; }
    }
    async function create() {
      if (!reason.value.trim()) { msg.className = 'msg err'; msg.textContent = '請填理由'; reason.focus(); return; }
      if (!confirm('為「' + name + '」建立「' + window.jobName(sel.value) + '」的應徵紀錄？\n\n・管道標示「人才庫轉介」，照一般規則判定，會出現在履歷覆核該職缺\n・原本職缺的覆核紀錄不變\n・之後可在「人才庫轉介紀錄」取消')) return;
      msg.className = 'msg'; msg.textContent = '建立中…（會重新計算，需要幾秒鐘）';
      const r = await (await fetch('/api/transfer', { method: 'POST', headers: H, body: JSON.stringify({ key, jobCode: sel.value, reason: reason.value, date: date.value }) })).json();
      if (!r.ok) { msg.className = 'msg err'; msg.textContent = r.error; return; }
      close();
      if (window.toast) window.toast(r.message);
      if (window.refreshAfterRules) await window.refreshAfterRules();
    }
    sel.onchange = () => { draft.value = ''; to.textContent = ''; };
    dlg.append(el('h3', { textContent: name + '｜人才庫轉介' }),
      el('label', {}, '要詢問的職缺'), sel,
      el('fieldset', {}, el('legend', { textContent: '1. 詢問應徵意願（系統不寄信）' }),
        el('div', { className: 'row' }, el('button', { type: 'button', textContent: '產生詢問意願草稿', onclick: mkDraft }), el('button', { type: 'button', textContent: '複製草稿', onclick: copy }), dmsg),
        to, draft, el('div', { className: 'dim', textContent: '範本可在「人資規則選項」→ 範本修改。' })),
      el('fieldset', {}, el('legend', { textContent: '2. 對方同意後，建立應徵紀錄' }),
        el('label', {}, '投遞日期（留白＝基準日）'), date,
        el('label', {}, '理由（必填）'), reason,
        el('div', { className: 'row' }, el('button', { type: 'button', className: 'primary', textContent: '建立應徵紀錄', onclick: create }))),
      msg, el('div', { className: 'row' }, el('button', { type: 'button', textContent: '關閉', onclick: close })));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    document.body.append(dlg); dlg.showModal();
  };

  // 人才庫轉介紀錄：列出建立過的應徵紀錄，可取消（需理由）
  window.renderTransfers = async function (box) {
    let d;
    try { d = await (await fetch('/api/transfers')).json(); } catch (e) { return; }
    const list = d.transfers || [];
    box.replaceChildren(el('h2', { textContent: '人才庫轉介紀錄：' + list.filter((t) => t.active).length + ' 筆' }));
    if (!list.length) { box.append(el('p', { className: 'msg', textContent: '還沒有從人才庫建立過應徵紀錄。在上方人才庫或履歷資料庫所選候選人的面板按「轉介…」。' })); return; }
    const tb = el('tbody');
    for (const t of list) {
      const undo = async () => {
        const why = prompt('取消「' + t.name + '」的「' + t.jobTitle + '」應徵紀錄？\n（這份應徵會從履歷覆核移除；原職缺的覆核紀錄不受影響）\n請輸入理由（必填）：');
        if (!why || !why.trim()) return;
        const r = await (await fetch('/api/transfer', { method: 'POST', headers: H, body: JSON.stringify({ action: 'undo', id: t.id, reason: why }) })).json();
        if (!r.ok) { alert(r.error); return; }
        if (window.toast) window.toast(r.message);
        if (window.refreshAfterRules) await window.refreshAfterRules();
      };
      tb.append(el('tr', {}, el('td', { textContent: t.name }), el('td', { textContent: t.fromJob || '—' }), el('td', { textContent: t.jobTitle }),
        el('td', { textContent: t.receivedOn }), el('td', { textContent: t.reason }),
        el('td', {}, t.active ? el('button', { type: 'button', className: 'clr', textContent: '取消', onclick: undo }) : el('span', { className: 'dim', textContent: '已取消（' + (t.undoneAt || '').slice(0, 10) + '｜' + t.undoReason + '）' }))));
    }
    const wrap = el('div', { className: 'wrap fit8' }, window.fxTable([10, 16, 16, 11, 31, 16], el('thead', {}, el('tr', {}, ...['姓名', '原應徵職缺', '轉介到', '投遞日期', '理由', '取消'].map((x) => el('th', { textContent: x })))), tb));
    box.append(wrap);
    if (window.fit8) window.fit8(wrap);
  };
})();
