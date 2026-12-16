// 「履歷覆核」分頁（p4）與「面試」（p14）「備取」（p15）「不適合」（p16）三個分頁（2026-12-11 依使用者要求拆開）：
// 履歷覆核列「待覆核」的人：「符合」「條件待確認」一張表（同組依投遞先後），「不符合（未達）」另一張表；
// 標了決定就移到該決定的分頁（三頁每列沒有決定欄；改決定用上方批次列：勾選 → 標為其他決定或退回履歷覆核）。面試頁依加分高到低排（同分先投遞者先），
// 並排比較（生成比較圖）在面試頁；「給主管的名單」切換成不含電話、Email 的版本。不適合頁有婉拒信草稿（系統不寄信）。
// 跨職缺推薦、人才庫回撈、系統排序對照仍在履歷覆核。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  // 「條件待確認」＝系統的判定（履歷缺少某條必要條件的證據）；「待覆核」＝人資還沒標決定。兩者用不同名稱，避免混淆。
  const LABEL = { pass: '符合', pending: '條件待確認', fail: '未達' };
  const COLOR = { pass: '#1b7a2b', pending: '#a15c00', fail: '#b00020' };
  const ICON = { pass: '✔', pending: '？', fail: '✘' };

  // 表格存成 PDF（給主管的名單用，2026-12-16）：每頁用 canvas 畫成 A4 橫式圖片（中文用電腦內建字型），
  // 再組成只含圖片的 PDF。不用外部套件、不連網路。表頭每頁重畫，頁尾寫頁碼。
  function tablePdf(title, sub, heads, rows, widths) {
    const W = 1754, H = 1240, M = 70, S = 2; // A4 橫式 150dpi；S＝畫面放大倍數（字比較清楚）
    const FONT = '"Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif';
    const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
    const g = cv.getContext('2d'); g.scale(S, S);
    const tw = W - M * 2, sum = widths.reduce((a, b) => a + b, 0), colW = widths.map((x) => x / sum * tw);
    const PAD = 8, LH = 26, top0 = M + 90, bottom = H - M - 30;
    const wrap = (txt, w, font) => { // 依寬度斷行（中文一字一字量）
      g.font = font; const out = [];
      for (const para of String(txt ?? '').split('\n')) {
        let line = '';
        for (const ch of para) { if (line && g.measureText(line + ch).width > w - PAD * 2) { out.push(line); line = ch; } else line += ch; }
        out.push(line);
      }
      return out;
    };
    const BODY = '18px ' + FONT, HEAD = 'bold 18px ' + FONT;
    const headLines = heads.map((h, i) => wrap(h, colW[i], HEAD)), headH = Math.max(...headLines.map((l) => l.length)) * LH + PAD * 2;
    const laid = rows.map((r) => { const ls = r.map((x, i) => wrap(x, colW[i], BODY)); return { ls, h: Math.max(1, ...ls.map((l) => l.length)) * LH + PAD * 2 }; });
    const pages = [[]]; let y = top0 + headH;
    for (const r of laid) { if (y + r.h > bottom && pages[pages.length - 1].length) { pages.push([]); y = top0 + headH; } pages[pages.length - 1].push(r); y += r.h; }
    const jpgs = pages.map((pg, pi) => {
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#236C4D'; g.font = 'bold 30px ' + FONT; g.textBaseline = 'top'; g.fillText(title, M, M);
      g.fillStyle = '#4C6658'; g.font = '18px ' + FONT; g.fillText(sub, M, M + 46);
      const row = (lines, h, yy, head, odd) => {
        let x = M;
        lines.forEach((ls, i) => {
          g.fillStyle = head ? '#236C4D' : odd ? '#F4F9F5' : '#fff'; g.fillRect(x, yy, colW[i], h);
          g.strokeStyle = '#CBDED2'; g.lineWidth = 1; g.strokeRect(x + 0.5, yy + 0.5, colW[i], h);
          g.fillStyle = head ? '#fff' : '#213D33'; g.font = head ? HEAD : BODY;
          ls.forEach((t, k) => g.fillText(t, x + PAD, yy + PAD + k * LH + 3));
          x += colW[i];
        });
      };
      let yy = top0; row(headLines, headH, yy, true); yy += headH;
      pg.forEach((r, k) => { row(r.ls, r.h, yy, false, k % 2); yy += r.h; });
      g.fillStyle = '#4C6658'; g.font = '16px ' + FONT; g.textAlign = 'center'; g.fillText('第 ' + (pi + 1) + ' / ' + pages.length + ' 頁', W / 2, H - M); g.textAlign = 'left';
      const b64 = cv.toDataURL('image/jpeg', 0.9).split(',')[1], bin = atob(b64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      return u;
    });
    // 組 PDF：1 目錄、2 頁面樹，每頁 3 個物件（頁、內容、圖片）
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0; const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const PW = 842, PH = 595, n = jpgs.length;
    put('%PDF-1.4\n%âã\n');
    const obj = (no, body) => { offs[no] = len; put(no + ' 0 obj\n'); for (const b of [].concat(body)) put(b); put('\nendobj\n'); };
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Count ' + n + ' /Kids [' + jpgs.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + '] >>');
    jpgs.forEach((jpg, i) => {
      const p = 3 + i * 3, c = p + 1, im = p + 2, draw = 'q ' + PW + ' 0 0 ' + PH + ' 0 0 cm /Im0 Do Q';
      obj(p, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH + '] /Resources << /XObject << /Im0 ' + im + ' 0 R >> >> /Contents ' + c + ' 0 R >>');
      obj(c, ['<< /Length ' + draw.length + ' >>\nstream\n', draw, '\nendstream']);
      obj(im, ['<< /Type /XObject /Subtype /Image /Width ' + W * S + ' /Height ' + H * S + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpg.length + ' >>\nstream\n', jpg, '\nendstream']);
    });
    const total = 3 + n * 3, xref = len;
    put('xref\n0 ' + total + '\n0000000000 65535 f \n' + offs.slice(1, total).map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join(''));
    put('trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return new Blob(parts, { type: 'application/pdf' });
  }
  let data = null;
  let byKey = new Map(); // 候選人鍵（職缺:電話）→ 履歷資料庫那一列（同一套篩選條件）
  let cand = new Map(); // 候選人鍵 → 覆核資料（決定、理由、備註、已回覆、逾期、提醒、聯絡資料）
  let cur = 'p4'; // 目前顯示的分頁：p4＝履歷覆核；p14／p15／p16＝面試／備取／不適合
  const DEC = { p14: '面試', p15: '備取', p16: '不適合' };
  // 已回覆（p21，2026-12-16 依使用者要求）：面試／備取／不適合勾了「已回覆」的人移到這個子分頁；取消勾選就回到原本的決定分頁
  const REP = 'p21';
  const DPAGES = [...Object.keys(DEC), REP];
  const DEC_LABEL = { 面試: '面試', 備取: '備取', 不適合: '不適合' };
  // 各頁的信件草稿（2026-12-11 依使用者要求：面試、備取頁也有，和不適合的婉拒信一樣；範本在規則設定→範本）
  const MAIL = { 面試: '面試信', 備取: '備取信', 不適合: '婉拒信' };
  const PG = {}; // 三個決定分頁的元件（職缺選單、搜尋框、表格區…）
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  // 並排比較的勾選：以「人」為單位（同一人在不同職缺表格勾哪一個都算同一位），鍵用此人第一個應徵職缺的候選人鍵
  const pick = new Map();
  const personKey = (key) => { const d = byKey.get(key); return d ? d.jobs[0].candidateKey : key; };

  const badge = (s) => el('span', { textContent: LABEL[s], style: `background:${COLOR[s]};color:#fff;padding:1px 8px;border-radius:10px;font-size:12px;white-space:nowrap` });
  const htmlLine = (h) => { const d = el('div', { className: 'ev' }); d.innerHTML = h; return d; }; // 內容在伺服器端已跳脫，只含 <mark>

  function detail(r) {
    const box = el('div', { className: 'jd' });
    box.append(el('div', { className: 'sub', textContent: r.rankReason }));
    box.append(el('b', { textContent: '必要條件' }));
    for (const m of r.must) {
      const d = el('div', { className: 'm' }, el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }));
      for (const e of m.evidence) d.append(htmlLine(e));
      // AI 輔助（2026-12-14）：條件待確認時，找履歷裡可能相關的原文（只提示，不改判定）
      if (m.status === 'pending' && r.key && m.id) d.append(window.aiBtn('evidence', 'AI 找相關原文', async (bt) => {
        const x = await window.aiCall('evidence', { key: r.key, mustId: m.id, job: r.targetJob || r.jobCode || '' }, bt);
        if (!x.ok) return;
        const q = x.result.quotes || [];
        bt.after(el('div', { className: 'aibox' }, window.aiNote('AI 找到可能相關的原文（只是提示，不代表符合；判定不變）'),
          ...(q.length ? q.map((y) => el('div', {}, el('span', { textContent: '「' + y.text + '」' }), el('span', { className: 'dim', textContent: y.why ? '　' + y.why : '' }))) : [el('div', { className: 'dim', textContent: 'AI 沒有找到相關的原文' })])));
      }));
      box.append(d);
    }
    box.append(el('b', { textContent: `加分條件（${r.bonusCount}/${r.bonusTotal} 分）` }));
    if (!r.bonus.length) box.append(el('div', { className: 'dim', textContent: '沒有符合的加分條件' }));
    for (const b of r.bonus) box.append(el('div', { className: 'm' }, el('b', { textContent: '＋' + (b.weight || 1) + ' ' + b.label }), htmlLine(b.evidence)));
    return box;
  }

  function say(t, ok) { const m = cur === 'p4' ? $('#jmsg') : PG[cur].msg; m.textContent = t; m.className = 'msg ' + (ok ? 'ok' : 'err'); }
  // 儲存後重畫表格時保留捲動位置（整頁與每張表格內的捲軸）
  const wrapsOf = () => [...document.querySelectorAll('#' + cur + ' .wrap')];
  function snapScroll() { return { y: window.scrollY, wraps: wrapsOf().map((w) => w.scrollTop) }; }
  function restoreScroll(k) {
    const ws = wrapsOf();
    ws.forEach((w, i) => { if (window.fitWrap) window.fitWrap(w); if (k.wraps[i] !== undefined) w.scrollTop = k.wraps[i]; });
    window.scrollTo(0, k.y);
  }
  // 覆核篩選（履歷覆核只列待覆核的人）：逾期全部／本週收件／積件
  function reviewKeep(c) {
    const v = $('#jrv').value;
    if (!v) return true;
    if (!c) return false;
    if (v === 'od') return !!c.overdue;
    if (v === 'odw') return !!c.overdue && !c.overdueBacklog;
    if (v === 'odb') return !!c.overdueBacklog;
    return true;
  }
  // 待確認條件篩選：只留卡在選定那一條必要條件（條件待確認）的人
  // 只算判定是「條件待確認」的人（已經未達的不用再電話確認）
  // （2026-12-11 依使用者要求拿掉待確認條件、搜尋與灰色篩選框；履歷覆核只剩職缺、判定、逾期三個篩選）
  // 履歷覆核的順序：符合 → 條件待確認，同組依投遞先後（加分只用在面試頁的排序，2026-12-11 依使用者要求）
  const firstAt = (r) => r.firstReceivedAt || '';
  function sortRows(rows) {
    const g = (r) => (r.status === 'pass' ? 0 : 1);
    return rows.map((r, i) => [r, i]).sort((a, b) => g(a[0]) - g(b[0]) || firstAt(a[0]).localeCompare(firstAt(b[0])) || a[1] - b[1]).map((x) => x[0]);
  }
  // 判定欄：狀態標籤；條件待確認者列出卡在哪幾條（通常要電話確認）
  function statusCell(r) {
    if (r.noMust) return el('td', {}, badge('pending'), el('div', { className: 'pendc', textContent: '尚未設定必要條件', title: '這個職缺還沒有設定必要條件，請到「評分設定」設定，或由人資自行確認' }));
    const td = el('td', {}, badge(r.status));
    const p = r.must.filter((m) => m.status === 'pending').map((m) => m.label);
    if (r.status === 'pending' && p.length) td.append(el('div', { className: 'pendc', textContent: '需確認：' + p.join('、'), title: '履歷沒有這幾條的證據，可電話確認後再覆核' }));
    return td;
  }
  // 姓名欄：勾選框、姓名、聯絡資料、改派前的覆核紀錄
  // 這個職缺指定的「覆核時優先顯示」欄位（評分設定，2026-12-10）
  function fieldText(d, k) {
    const v = d[k];
    if (k === 'experiences') return (v || []).map((e) => [e.company, e.title, e.period, e.type].filter(Boolean).join(' ')).join('；') || d.freeTextExperience || '';
    if (Array.isArray(v)) return v.join('；');
    return v == null ? '' : String(v);
  }
  function priorityFields(r) {
    const fs = ((data.rules[r.jobCode] || {}).reviewFields) || [];
    const d = byKey.get(r.key);
    if (!fs.length || !d) return '';
    return el('div', { className: 'pfields' }, ...fs.map(([k, t]) => {
      const s = fieldText(d, k).trim();
      return el('div', { title: s || '未提供' }, el('b', { textContent: t + '：' }), s ? (s.length > 60 ? s.slice(0, 60) + '…' : s) : el('span', { className: 'dim', textContent: '未提供' }));
    }));
  }
  function nameCell(r, c, pickable) {
    const td = el('td', {}, ...(pickable ? [pickBox(r)] : []), r.name + (r.submissions > 1 ? `（${r.submissions} 次投遞）` : ''));
    if (c) td.append(el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') }));
    td.append(priorityFields(r));
    for (const p of (c && c.previousReviews) || []) td.append(el('div', { className: 'prevrv', textContent: '↪ 原職缺 ' + p.jobTitle + ' 的覆核紀錄（已改派，僅供查閱）：' + (p.decision || '未決定') + (p.reason ? '｜' + p.reason : '') + (p.note ? '｜備註：' + p.note : '') + (p.updatedAt ? '｜' + p.updatedAt.slice(0, 16).replace('T', ' ') : '') }));
    return td;
  }
  // 提醒欄：逾期、履歷提醒（紅 ⚠／灰 ⓘ）、夾帶指令、旗標
  function warnCell(c, flags) {
    const td = el('td', {});
    if (c && c.overdue) td.append(el('div', { className: 'od', textContent: '逾期 ' + c.daysElapsed + ' ' + (c.dayUnit || '天') + (c.overdueBacklog ? '（積件）' : ''), title: (c.overdueBacklog ? '上週以前收件、到現在仍未處理的積件' : '本週收件、超過期限未處理') + '（這個職缺的期限：' + c.overdueLimit + ' ' + (c.dayUnit || '天') + '）' }));
    if (c && window.warnBtn) { const w = window.warnBtn(c, true); if (w) td.append(el('div', {}, w)); }
    if (c && c.securityFlags && c.securityFlags.length && window.tipBtn) td.append(el('div', {}, window.tipBtn('🛡夾帶指令', 'sec', '夾帶指令（已忽略、未採用，請人工留意）', c.securityFlags)));
    for (const f of flags || []) td.append(el('div', { className: f.level === 'warn' ? 'warn' : 'dim', textContent: '⚑ ' + f.text, style: 'cursor:default' }));
    return td;
  }
  // 面試／備取／不適合頁的「覆核（人資）：決定」欄已依使用者要求刪除（2026-12-11）：改決定用批次按鈕；備註在「各階段備註」欄；「已回覆」勾選在信件草稿按鈕下方（repliedBox，2026-12-14）。
  // 各階段備註（面試／備取／不適合頁）：最上面是這個階段的「備註」按鈕（跳出視窗編輯、單獨儲存，寫過的以灰字顯示），下面唯讀列出覆核備註與其他階段的備註
  function stageNotesCell(c, stage) {
    const ls = [];
    const td = el('td', {}, el('div', { style: 'margin-bottom:4px' }, ...noteBtn(c, stage)));
    const rv = [c.reason, c.note].filter(Boolean).join('｜');
    if (rv) ls.push(['覆核', rv]);
    for (const d of ['面試', '備取', '不適合']) if (d !== stage && (c.stageNotes || {})[d]) ls.push([DEC_LABEL[d], c.stageNotes[d]]);
    td.append(...ls.map(([t, v]) => el('div', { style: 'margin-bottom:3px' }, el('b', { textContent: t + '：' }), v)));
    return td;
  }

  // 履歷覆核的批次標決定（2026-12-11）：勾選多位，一次標面試／備取／不適合（各列備註框的內容一起存）
  // 每個分頁各自的勾選（履歷覆核、面試、備取、不適合；2026-12-11 依使用者要求三個決定分頁也能批次改決定或退回履歷覆核）
  const BATCH = { p4: new Set(), p14: new Set(), p15: new Set(), p16: new Set(), p21: new Set() };
  const bset = () => BATCH[cur];
  const RECPICK = new Map(); // 跨職缺推薦的勾選：「候選人鍵|推薦職缺」→ { key, jobCode, name }
  let shownKeys = [];
  function batchBox(c) {
    const cb = el('input', { type: 'checkbox', checked: bset().has(c.key), title: '勾選後可一次標決定', style: 'margin:0 4px 0 0;vertical-align:-2px' });
    cb.dataset.key = c.key;
    cb.onchange = () => { if (cb.checked) bset().add(c.key); else bset().delete(c.key); batchMsg(); };
    return cb;
  }
  // 履歷覆核的「備註」（2026-12-11 依使用者要求）：在「必要條件／理由」欄點「備註」，跳出視窗編輯並單獨儲存（不必標決定）。
  // 用 <dialog>（不用 popOn），點到別處不會關掉、打的字不會不見。存的是覆核備註（reason 欄）。
  // stage（面試／備取／不適合頁）＝編輯這個階段的備註（stageNotes），不給＝覆核備註
  function noteBtn(c, stage) {
    if (!c) return [];
    const lb = stage ? DEC_LABEL[stage] + '備註' : '備註';
    const b = el('button', { type: 'button', textContent: lb, title: '點一下編輯這個人的' + lb, style: (stage ? '' : 'margin-left:8px;') + 'padding:1px 10px', onclick: () => noteDialog(c, stage) });
    const t = ((stage ? (c.stageNotes || {})[stage] : c.reason) || '').trim();
    return t ? [b, el('div', { className: 'dim', title: t, style: 'font-size:12px;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', textContent: lb + '：' + (t.length > 30 ? t.slice(0, 30) + '…' : t) })] : [b];
  }
  let noteCss = false;
  // done：履歷資料庫借用同一個視窗時（window.openNote），儲存後由對方自己重畫
  function noteDialog(c, stage, done) {
    const lb = stage ? DEC_LABEL[stage] + '備註' : '備註';
    if (!noteCss) {
      noteCss = true;
      document.head.append(el('style', { textContent: [
        'dialog.jnote{border:1px solid var(--line,#cbded2);border-radius:10px;padding:16px 18px;max-width:560px;width:calc(100% - 40px);background:var(--paper,#fbfdf9)}',
        'dialog.jnote::backdrop{background:rgba(23,60,47,.35)}',
        'dialog.jnote h3{margin:0 0 10px}',
        'dialog.jnote textarea{width:100%;box-sizing:border-box;font:inherit;min-height:120px}',
        'dialog.jnote .row{display:flex;gap:8px;justify-content:flex-end;margin-top:10px}',
      ].join(' ') }));
    }
    const dlg = el('dialog', { className: 'jnote' });
    const ta = el('textarea', { value: (stage ? (c.stageNotes || {})[stage] : c.reason) || '', placeholder: '寫下這個人的' + lb + '（可不填）', maxLength: 2000 });
    const err = el('div', { className: 'msg err', hidden: true });
    const close = () => { dlg.close(); dlg.remove(); };
    const save = el('button', { type: 'button', className: 'primary', textContent: '儲存', onclick: async () => {
      save.disabled = true;
      let j;
      try { j = await (await fetch('/api/review', { method: 'POST', headers: H, body: JSON.stringify(stage ? { key: c.key, stageNotes: { [stage]: ta.value } } : { key: c.key, reason: ta.value }) })).json(); } catch (e) { j = { ok: false, error: '儲存失敗：' + e }; }
      save.disabled = false;
      if (!j.ok) { err.textContent = j.error; err.hidden = false; ta.focus(); return; }
      close();
      if (done) await done();
      else { const keep = snapScroll(); await load(); restoreScroll(keep); }
      if (window.toast) window.toast('已儲存' + lb + '：' + c.name, true);
    } });
    dlg.append(el('h3', { textContent: lb + '｜' + c.name }), ta,
      ...(!stage && c.note ? [el('div', { className: 'dim', style: 'font-size:12px;margin-top:6px', textContent: '系統註記（不可編輯）：' + c.note })] : []),
      err, el('div', { className: 'row' }, el('button', { type: 'button', textContent: '取消', onclick: close }), save));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); }); // Esc＝取消
    document.body.append(dlg);
    dlg.showModal();
    ta.focus();
  }

  // 表頭「#」的方框：一次勾選／取消這張表目前顯示的全部
  function allBox(keys) {
    const cb = el('input', { type: 'checkbox', title: '勾選／取消這張表目前顯示的全部', style: 'margin:0 4px 0 0;vertical-align:-2px' });
    cb.checked = keys.length > 0 && keys.every((k) => bset().has(k));
    cb.indeterminate = !cb.checked && keys.some((k) => bset().has(k));
    cb.disabled = !keys.length;
    cb.onchange = () => { keys.forEach((k) => (cb.checked ? bset().add(k) : bset().delete(k))); render(); };
    return cb;
  }
  // 批次按鈕放在各職缺表格的標題列右側（2026-12-14 依使用者示意圖）；按鈕作用於本分頁所有已勾選的人
  // 履歷覆核（待覆核）的四個子分頁共用這一組按鈕：符合條件／不符合的勾選走 batchSave，跨職缺推薦／人才庫回撈的勾選建立應徵紀錄後再標決定（2026-12-15 依使用者要求）
  const p4rec = () => cur === 'p4' && (p4Tab === 'rec' || p4Tab === 'tal');
  // 待覆核只處理目前子分頁看得到的勾選（切到別的子分頁後，原本勾的不會被一起標）
  const pickedKeys = () => {
    const ks = [...bset()].filter((k) => cand.has(k));
    if (cur !== 'p4') return ks;
    const vis = new Set([...document.querySelectorAll('#p4body input[data-key]')].filter((b) => b.offsetParent).map((b) => b.dataset.key));
    return ks.filter((k) => vis.has(k));
  };
  const selCount = () => (p4rec() ? RECPICK.size : pickedKeys().length);
  function syncBatch() {
    document.querySelectorAll('#' + cur + ' .jbatch button[data-dec]').forEach((b) => { b.disabled = !selCount(); });
    const m = document.querySelector('#' + cur + ' .jbmsg');
    if (m && p4rec()) { m.className = 'msg jbmsg'; m.textContent = RECPICK.size ? '已勾選 ' + RECPICK.size + ' 位' : ''; }
  }
  function batchGroup() {
    const v = DEC[cur];
    const btn = (label, decision, tip) => { const b = el('button', { type: 'button', className: decision === null ? '' : 'primary', textContent: label, disabled: !selCount(), title: tip || '把勾選的人標為「' + label + '」', onclick: () => (decision && p4rec() ? recInterview(decision) : batchSave(decision)) }); b.dataset.dec = decision || ''; return b; };
    return el('div', { className: 'bar jbatch' }, ...['面試', '備取', '不適合'].filter((d) => d !== v).map((d) => btn(d, d)),
      ...(v || cur === REP ? [btn('退回履歷覆核', null, '拿掉決定，回到「履歷覆核」的待覆核')] : []), el('span', { className: 'msg jbmsg' }));
  }
  const headRow = (head, ...right) => el('div', { className: 'jhead' }, head, ...right);
  function batchMsg() {
    const m = document.querySelector('#' + cur + ' .jbmsg'); if (!m) return;
    m.className = 'msg jbmsg'; m.textContent = ''; // 只用來顯示錯誤（class 要保留 jbmsg，下次才找得到）
    syncBatch();
    if (cur === 'p14') pickMsg();
  }
  // decision＝null：退回履歷覆核（拿掉決定，回到待覆核）
  async function batchSave(decision) {
    const keys = pickedKeys();
    if (!keys.length) return;
    const names = keys.map((k) => cand.get(k).name);
    const what = decision ? '標為「' + decision + '」' : '退回履歷覆核（拿掉決定）';
    if (!await ask('將下列 ' + keys.length + ' 位' + what + '？\n' + names.join('、'))) return;
    const items = keys.map((k) => ({ key: k, decision })); // 備註在「備註」視窗另存，這裡不動
    const j = await (await fetch('/api/review-batch', { method: 'POST', headers: H, body: JSON.stringify({ items }) })).json();
    if (!j.ok) { const m = document.querySelector('#' + cur + ' .jbmsg'); m.className = 'msg err jbmsg'; m.textContent = j.error; if (window.toast) window.toast(j.error, false); return; }
    keys.forEach((k) => bset().delete(k));
    if (window.refreshBadges) window.refreshBadges();
    await load();
    if (window.toast) window.toast('已將 ' + keys.length + ' 位' + what, true);
  }

  // 面試頁的並排比較改用「#」欄的勾選（2026-12-11：原本姓名旁另有一個方框，兩個方框容易勾錯，比較圖就不會產生）；以「人」為單位去重
  function cmpPicked() {
    const m = new Map();
    for (const k of BATCH.p14) { const c = cand.get(k); if (c && c.decision === '面試') m.set(personKey(k), c.name); }
    return m;
  }
  function pickMsg(t, ok) {
    if (!PG.p14) return;
    const m = PG.p14.picked;
    if (t) { m.className = 'msg ' + (ok ? 'ok' : 'err'); m.textContent = t; return; }
    const pk = cmpPicked();
    m.className = 'msg';
    m.textContent = pk.size ? '已勾選 ' + pk.size + ' 位：' + [...pk.values()].join('、') + (pk.size > 4 ? '（比較圖最多 4 位）' : '') : '勾選「#」欄的方框（2–4 位）可並排比較';
  }
  function pickBox(r) {
    const pk = personKey(r.key);
    const cb = el('input', { type: 'checkbox', title: '勾選後可並排比較', checked: pick.has(pk), style: 'margin:0 3px 0 0;vertical-align:-2px' });
    cb.onchange = () => {
      if (cb.checked) { if (pick.size >= 4) { cb.checked = false; pickMsg('最多勾選 4 位', false); return; } pick.set(pk, r.name); } else pick.delete(pk);
      pickMsg();
      // 同一人出現在其他職缺表格時，勾選狀態一起更新
      document.querySelectorAll('#p14 input[data-pk]').forEach((x) => { if (x.dataset.pk === pk) x.checked = pick.has(pk); });
    };
    cb.dataset.pk = pk;
    return cb;
  }
  // 並排比較的畫面；conditions＝搜尋框的文字（有寫時多列「條件：… 命中／沒有」）
  async function renderCompare(cmp, keys, conditions) {
    const r = await fetch('/api/compare', { method: 'POST', headers: H, body: JSON.stringify({ keys, conditions }) });
    const j = await r.json();
    cmp.replaceChildren();
    if (!j.ok) { cmp.append(el('p', { className: 'err', textContent: j.error })); return; }
    const head = el('tr', {}, el('th', { textContent: '項目' }), ...j.cols.map((c) => el('th', { textContent: c.name })));
    const body = j.rows.map(([f, label]) => el('tr', { style: j.differs[f] ? 'background:#fff7e0' : '' }, el('th', { textContent: label + (j.differs[f] ? ' ≠' : ''), style: 'background:#eef3f9;color:#222;text-align:left' }), ...j.cols.map((c) => el('td', { textContent: c[f], style: 'white-space:pre-line' }))));
    if (j.cols[0].hits.length) j.cols[0].hits.forEach((h, i) => body.push(el('tr', {}, el('th', { textContent: '條件：' + h.alts.join(' 或 '), style: 'background:#eef3f9;color:#222;text-align:left' }), ...j.cols.map((c) => el('td', { textContent: c.hits[i].matched ? '✔ 命中' : '✘ 沒有', className: c.hits[i].matched ? 'ok' : 'err' })))));
    cmp.append(el('h2', { textContent: '並排比較（有差異的項目標成淡黃色）' }), el('div', { className: 'wrap', style: 'max-height:none' }, window.fxTable([18, ...j.cols.map(() => 82 / j.cols.length)], el('thead', {}, head), el('tbody', {}, ...body))));
  }
  // 按鈕列位置不動：比較表出現或消失後，把畫面捲回原處
  function keepBar(f) { const b = PG.p14.cmpbar, y = b.getBoundingClientRect().top; return Promise.resolve(f()).then(() => window.scrollBy(0, b.getBoundingClientRect().top - y)); }

  // 「並排比較」按鈕：點一下產生比較表，再點一下收起（按鈕文字跟著變）
  const CMP_ON = '生成比較圖', CMP_OFF = '收起比較圖';
  function hideCompare() { PG.p14.cmpout.replaceChildren(); PG.p14.cmp.textContent = CMP_ON; }
  function toggleCompare() {
    const o = PG.p14.cmpout;
    if (o.children.length) { keepBar(hideCompare); return; }
    const pk = cmpPicked();
    if (pk.size < 2 || pk.size > 4) { pickMsg(pk.size > 4 ? '比較圖最多 4 位，目前勾了 ' + pk.size + ' 位' : '請在「#」欄勾選 2 到 4 位', false); return; }
    keepBar(() => renderCompare(o, [...pk.keys()], PG.p14.q.value).then(() => { if (o.children.length) PG.p14.cmp.textContent = CMP_OFF; }));
  }

  let rtok = 0;
  const NOPICK = '-'; // 尚未挑職缺
  let p4Tab = 'main'; // 待覆核 目前的子分頁：main 符合條件／rec 跨職缺推薦／tal 人才庫回撈／fail 不符合
  let wantFirst = false; // 其他頁要求「不指定職缺」時，改選第一個職缺（職缺選單沒有「全部」）
  const jobSels = () => [$('#jjob'), ...Object.values(PG).map((P) => P.job)].filter(Boolean);
  const PICK_HINT = '請從上方「職缺」下拉式選單挑選職缺';
  async function render() {
    if (cur !== 'p4') return renderDecision();
    ++rtok;
    const root = $('#p4body');
    root.replaceChildren();
    shownKeys = [];
    if (!data) return;
    const job = $('#jjob').value, st = $('#jst').value;
    // 起始畫面不列表格（2026-12-14 依使用者要求）：先從「職缺」選單挑職缺
    if (job === NOPICK) { root.append(el('p', { className: 'msg', style: 'font-size:16px', textContent: PICK_HINT })); return; }
    // 一次看一個職缺；下方用底線子分頁切換 符合條件／跨職缺推薦／人才庫回撈／不符合（2026-12-15 依使用者要求）
    const mainPane = el('div'), recPane = el('div'), talPane = el('div'), failPane = el('div');
    const TABS = [['main', '符合條件', mainPane], ['rec', '跨職缺推薦', recPane], ['tal', '人才庫回撈', talPane], ['fail', '不符合', failPane]]
      .map(([id, name, pane]) => ({ id, name, pane, b: el('button', { type: 'button', textContent: name, 'data-ai': { main: 'evidence', tal: 'talent-similar' }[id], onclick: () => showTab(id) }) }));
    const T = Object.fromEntries(TABS.map((t) => [t.id, t]));
    function showTab(id) {
      p4Tab = id;
      for (const t of TABS) { const on = t.id === id; t.pane.hidden = !on; t.b.classList.toggle('primary', on); t.b.setAttribute('aria-pressed', String(on)); }
      for (const w of root.querySelectorAll('.wrap')) if (window.fitWrap && w.offsetParent) window.fitWrap(w);
      syncBatch();
    }
    const j = data.jobs.find((x) => x.code === job);
    if (j) {
      const todo = j.rows.filter((r) => r.status !== 'fail' && !(cand.get(r.key) || {}).decision);
      const rows = sortRows(todo.filter((r) => (!st || r.status === st) && reviewKeep(cand.get(r.key))));
      // 不符合（未達）另列一個子分頁；不算在待覆核人數
      const fails = j.rows.filter((r) => r.status === 'fail' && !(cand.get(r.key) || {}).decision);
      const failRows = (!st || st === 'fail') ? fails.filter((r) => reviewKeep(cand.get(r.key))).sort((a, b) => firstAt(a).localeCompare(firstAt(b))) : [];
      const head = el('h2', { textContent: j.title });
      if (j.closed) head.append(el('span', { className: 'warn', style: 'font-size:13px;cursor:default', textContent: '［已關閉：不接受其他職缺的推薦］' }));
      const nP = todo.filter((r) => r.status === 'pass').length;
      head.append(el('small', { textContent: `　待覆核：符合 ${nP}｜條件待確認 ${todo.length - nP}` + (rows.length !== todo.length ? `｜篩選後顯示 ${rows.length} 位` : '') + '　' }));
      const rule = data.rules[j.code];
      head.append(window.popOn(el('span', { className: 'poplink', textContent: '▸ 看這個職缺的規則', style: 'font-weight:normal;font-size:12px' }),
        () => [el('b', { textContent: j.title + '｜評分規則' }), el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })]));
      root.append(headRow(head));
      const table = (list, empty) => {
        const tb = el('tbody');
        list.forEach((r, i) => {
          const c = cand.get(r.key);
          if (c) shownKeys.push(c.key);
          tb.append(el('tr', { className: c && focusName && c.name === focusName ? 'jfocus' : '', style: c && focusName && c.name === focusName ? 'background:#fff7e0' : '' }, el('td', { title: '勾選後可一次標決定' }, ...(c ? [batchBox(c)] : []), String(i + 1)), nameCell(r, c),
            statusCell(r),
            el('td', {}, window.popOn(el('span', { className: 'poplink', textContent: '▸ ' + r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }), () => [el('b', { textContent: r.name + '｜' + j.title + '｜逐條理由' }), detail(r)], true), ...noteBtn(c)),
            warnCell(c, r.flags)));
        });
        if (!list.length) tb.append(el('tr', {}, el('td', { colSpan: 5, textContent: empty })));
        return window.fit8(el('div', { className: 'wrap' }, window.fxTable([6, 22, 14, 36, 22], el('thead', {}, el('tr', {}, el('th', {}, allBox(list.map((r) => r.key).filter((k) => cand.has(k))), '#'), ...['姓名／聯絡', '判定', '必要條件／理由', '提醒'].map((t) => el('th', { textContent: t })))), tb)));
      };
      mainPane.append(table(rows, '沒有符合條件的人'));
      failPane.append(table(failRows, '沒有不符合的人'));
      T.main.b.textContent = '符合條件（' + rows.length + '）';
      T.fail.b.textContent = '不符合（' + failRows.length + '）';
    }
    root.append(el('div', { className: 'jhead', style: 'margin-top:14px' }, el('div', { className: 'bar subtabs' }, ...TABS.map((t) => t.b)), batchGroup()), mainPane, recPane, talPane, failPane);
    showTab(p4Tab);
    // 沒有判定結果的履歷（未對應職缺或尚未評分）也要能覆核，不可消失
    const judged = new Set(data.jobs.flatMap((j) => j.rows.map((r) => r.key)));
    const orphan = [...cand.values()].filter((c) => !judged.has(c.key) && !c.decision && (!job || c.jobCode === job) && !st && reviewKeep(c));
    if (orphan.length) {
      mainPane.append(el('h3', { textContent: `無法判定的履歷（未對應職缺或尚未評分，待覆核）：${orphan.length} 位` }));
      const tb0 = el('tbody');
      for (const c of orphan) { shownKeys.push(c.key); tb0.append(el('tr', {}, el('td', {}, batchBox(c), c.name, el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') })),
        el('td', { textContent: c.jobTitle || '未對應職缺' }), warnCell(c, []), el('td', {}, ...noteBtn(c)))); }
      mainPane.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([24, 20, 26, 30], el('thead', {}, el('tr', {}, el('th', {}, allBox(orphan.map((c) => c.key)), '姓名／聯絡'), ...['應徵職缺', '提醒', '備註'].map((t) => el('th', { textContent: t })))), tb0))));
    }
    const ft = focusName && root.querySelector('tr.jfocus'); focusName = '';
    if (ft) { const t = TABS.find((x) => x.pane.contains(ft)); if (t && t.id !== p4Tab) showTab(t.id); ft.scrollIntoView({ block: 'center' }); }
    for (const k of [...BATCH.p4]) if (!cand.has(k) || cand.get(k).decision) BATCH.p4.delete(k);
    batchMsg();
    const recs = data.recommended.filter((r) => !job || r.targetJob === job);
    T.rec.b.textContent = '跨職缺推薦（' + (window.POL && window.POL.crossJob === false ? 0 : recs.length) + '）';
    const POL = window.POL || {};
    const consent = (box) => POL.consent === 'beforeContact' ? box.append(el('p', { className: 'msg err', textContent: '⚠ 依規則設定：主動聯絡這些人之前，請先徵得本人同意。' })) : null;
    if (POL.crossJob === false) recPane.append(el('p', { className: 'msg', textContent: '依規則設定：不拿應徵者資料比對他沒投的職缺，所以不產生跨職缺推薦。' }));
    else consent(recPane);
    const title = (code) => (data.jobs.find((j) => j.code === code) || {}).title || '';
    // 建議推薦與可能適合合併成一張表（2026-12-11 依使用者要求，版面同履歷覆核）：依推薦職缺分表，每表先建議推薦、再可能適合；
    // 欄位＝#、姓名／聯絡（下方小字原應徵）、判定（建議推薦／可能適合＋需確認的條件）、必要條件／理由（看逐條理由）、原應徵。這些人沒投該職缺，所以沒有勾選與覆核。
    const TIER = { recommend: ['建議推薦', COLOR.pass, '必要條件全部符合'], possible: ['可能適合', COLOR.pending, '沒有未達、但有條件待確認'] };
    const tierCell = (r) => {
      const [t, col, tip] = TIER[r.tier] || [r.tier, '#666', ''];
      const td = el('td', {}, el('span', { textContent: t, title: tip, style: 'background:' + col + ';color:#fff;padding:1px 8px;border-radius:10px;font-size:12px;white-space:nowrap' }));
      const p = r.must.filter((m) => m.status === 'pending').map((m) => m.label);
      if (p.length) td.append(el('div', { className: 'pendc', textContent: '需確認：' + p.join('、') }));
      return td;
    };
    // 勾選後「面試」（2026-12-11 依使用者要求；跨職缺推薦與人才庫回撈共用同一份勾選）：替每位建立該職缺的應徵紀錄（同人才庫轉介，管道＝人才庫轉介，可取消），再標為面試
    const valid = new Set([...(POL.crossJob !== false ? recs : []), ...(POL.talentPool !== false ? (data.talent || []).filter((r) => !job || r.targetJob === job) : [])].map((r) => r.key + '|' + r.targetJob));
    for (const k of [...RECPICK.keys()]) if (!valid.has(k)) RECPICK.delete(k);
    const recSync = syncBatch;
    const recBox = (r) => { const id = r.key + '|' + r.targetJob; const cb = el('input', { type: 'checkbox', checked: RECPICK.has(id), style: 'margin:0 4px 0 0;vertical-align:-2px', title: '勾選後可按上方「面試」' });
      cb.onchange = () => { if (cb.checked) RECPICK.set(id, { key: r.key, jobCode: r.targetJob, name: r.name }); else RECPICK.delete(id); recSync(); const t = cb.closest('table'); const h = t && t.querySelector('thead input'); if (h) { const bs = [...t.querySelectorAll('tbody input')]; h.checked = bs.every((b) => b.checked); h.indeterminate = !h.checked && bs.some((b) => b.checked); } };
      return cb; };
    const recAll = (list) => { const ids = list.map((r) => r.key + '|' + r.targetJob); const cb = el('input', { type: 'checkbox', title: '勾選／取消這張表的全部', style: 'margin:0 4px 0 0;vertical-align:-2px' });
      cb.checked = ids.length > 0 && ids.every((x) => RECPICK.has(x)); cb.indeterminate = !cb.checked && ids.some((x) => RECPICK.has(x));
      cb.onchange = () => { const t = cb.closest('table'); t.querySelectorAll('tbody input').forEach((b) => { if (b.checked !== cb.checked) { b.checked = cb.checked; b.onchange(); } }); };
      return cb; };
    if (POL.crossJob !== false) {
      const order = (x) => (x.tier === 'recommend' ? 0 : 1);
      let any = false;
      for (const j of data.jobs) {
        const list = recs.filter((r) => r.targetJob === j.code).map((r, i) => [r, i]).sort((x, y) => order(x[0]) - order(y[0]) || x[1] - y[1]).map((x) => x[0]);
        if (!list.length) continue;
        any = true;
        const nR = list.filter((r) => r.tier === 'recommend').length;
        const head = el('h3', { textContent: j.title }, el('small', { textContent: '　建議推薦 ' + nR + '｜可能適合 ' + (list.length - nR) + '　' }));
        const rule = data.rules[j.code];
        head.append(window.popOn(el('span', { className: 'poplink', textContent: '▸ 看這個職缺的規則', style: 'font-weight:normal;font-size:12px' }),
          () => [el('b', { textContent: j.title + '｜評分規則' }), el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })]));
        recPane.append(headRow(head));
        const tb2 = el('tbody');
        list.forEach((r, i) => {
          const c = cand.get(r.key);
          const applied = r.appliedJobs.map((x) => title(x) || x).join('、');
          tb2.append(el('tr', {}, el('td', { title: '建議推薦在前、可能適合在後' }, recBox(r), String(i + 1)),
            el('td', {}, r.name, ...(c ? [el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') })] : [])),
            tierCell(r),
            el('td', {}, window.popOn(el('span', { className: 'poplink', textContent: '▸ ' + r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }),
              () => [el('b', { textContent: r.name + '｜推薦到 ' + j.title + '｜逐條理由與加分' }), detail({ rankReason: '', must: r.must, bonus: r.bonus, bonusCount: r.bonusCount, bonusTotal: r.bonusTotal })], true),
              r.bonusTotal ? el('div', { className: 'dim', style: 'font-size:12px', textContent: '加分 ' + r.bonusCount + '/' + r.bonusTotal }) : ''),
            el('td', { textContent: applied })));
        });
        recPane.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([6, 22, 18, 30, 24], el('thead', {}, el('tr', {}, el('th', {}, recAll(list), '#'), ...['姓名／聯絡', '判定', '必要條件／理由', '原應徵'].map((t) => el('th', { textContent: t })))), tb2))));
      }
      if (!any) recPane.append(el('p', { className: 'msg', textContent: '目前沒有建議推薦或可能適合的人。' }));
    }

    // 人才庫回撈（暫定）：曾標備取／不適合、目前符合其他開放中職缺的人
    const talent = (data.talent || []).filter((r) => !job || r.targetJob === job);
    if (POL.talentPool === false) { recSync(); talPane.append(el('p', { className: 'msg', textContent: '依規則設定：備取、不適合的人不再找回來，所以不列人才庫、也不提醒。' })); return; }
    T.tal.b.textContent = `人才庫回撈（${talent.length}）`;
    // AI 輔助（2026-12-14）：依職缺找背景意思相近的其他應徵者（只是參考，不改推薦規則、不代表符合必要條件）
    {
      const sel = el('select', {}, ...data.jobs.map((j) => new Option(j.title, j.code)));
      const out = el('div');
      const b = window.aiBtn('talent-similar', 'AI 找意思相近的人選', async (bt) => {
        const x = await window.aiCall('talent-similar', { job: sel.value }, bt);
        if (!x.ok) return;
        const it = x.result.items || [];
        out.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 找到 ' + it.length + ' 位背景相近的人（只是參考，不代表符合必要條件；要轉介請到履歷資料庫點此人 →「轉介…」）'),
          ...it.map((y) => el('div', {}, el('b', { textContent: y.name }), el('span', { className: 'dim', textContent: '（原應徵 ' + y.from + '）' }), '　' + y.reason))));
      });
      talPane.append(el('div', { className: 'bar aibtn aibtn-talent-similar', style: 'border:0;background:none;padding:0' }, el('label', {}, '職缺 ', sel), b), out);
    }
    consent(talPane);
    // 版面比照跨職缺推薦（2026-12-11 依使用者要求）：依目前符合的職缺分表，#（勾選）、姓名／聯絡、先前的決定、必要條件／理由、轉介（詢問意願草稿）
    for (const j of data.jobs) {
      const list = talent.filter((r) => r.targetJob === j.code);
      if (!list.length) continue;
      const hd = el('h3', { textContent: j.title }, el('small', { textContent: '　符合全部必要條件 ' + list.length + ' 位　' }));
      const rule = data.rules[j.code];
      hd.append(window.popOn(el('span', { className: 'poplink', textContent: '▸ 看這個職缺的規則', style: 'font-weight:normal;font-size:12px' }),
        () => [el('b', { textContent: j.title + '｜評分規則' }), el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })]));
      talPane.append(headRow(hd));
      const tb3 = el('tbody');
      list.forEach((r, i) => {
        const c = cand.get(r.key);
        tb3.append(el('tr', {}, el('td', {}, recBox(r), String(i + 1)),
          el('td', {}, r.name, ...(c ? [el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') })] : [])),
          el('td', {}, ...r.previous.map((p) => el('div', {}, el('b', { textContent: title(p.job) + '：' + p.decision }), p.reason ? el('div', { className: 'dim', style: 'font-size:12px', textContent: p.reason }) : ''))),
          el('td', {}, window.popOn(el('span', { className: 'poplink', textContent: '▸ ' + r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }),
            () => [el('b', { textContent: r.name + '｜' + j.title + '｜逐條理由' }), ...r.must.map((m) => el('div', { className: 'm' }, el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }), ...m.evidence.map(htmlLine)))], true)),
          el('td', {}, el('button', { type: 'button', textContent: '轉介…', title: '產生詢問意願的信件草稿；對方同意後建立這個職缺的應徵紀錄', onclick: () => window.openTransfer({ key: r.key, name: r.name, job: r.targetJob, applied: ((byKey.get(r.key) || {}).jobs || []).map((x) => x.code) }) }))));
      });
      talPane.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([6, 22, 24, 34, 14], el('thead', {}, el('tr', {}, el('th', {}, recAll(list), '#'), ...['姓名／聯絡', '先前的決定（理由）', '必要條件／理由', '轉介'].map((t) => el('th', { textContent: t })))), tb3))));
    }
    if (!talent.length) talPane.append(el('p', { className: 'msg', textContent: '目前沒有。標過備取或不適合的人，若符合其他開放中的職缺，會出現在這裡。' }));
    recSync();
  }

  // 面試／備取／不適合三個分頁（2026-12-11）：各職缺一張表；每列沒有決定欄，改決定用上方批次列（勾選 → 標為其他決定或退回履歷覆核），可寫該階段備註、不適合頁有婉拒信草稿。
  // 面試＝加分高到低（同分先投遞者先）；備取、不適合＝投遞先後。面試頁可勾 2–4 位並排比較、可切換給主管的名單。
  // 履歷覆核／面試／備取／不適合改成同一組子分頁（2026-12-14 依使用者要求），左側選單只留「履歷覆核」
  // 「待覆核」子分頁旁的紅色數字＝左側「履歷覆核」的數字（2026-12-16 依使用者要求統一提醒；dashboard.js 的 setBadges() 更新 .nbq）
  function qBadge() { const t = window.lastTodo, q = t ? (t.reviewQueue ?? t.undecided) : 0; return el('span', { className: 'nbadge hot nbq', hidden: !q, textContent: String(q || 0) }); }
  // 面試／備取／不適合子分頁旁的紅色數字＝該決定還沒勾「已回覆」的人數（class nbd，setBadges() 更新）
  function decBadge(d) { const n = ((window.lastTodo || {}).unreplied || {})[d] || 0; const b = el('span', { className: 'nbadge hot nbd', hidden: !n, textContent: String(n) }); b.dataset.dec = d; return b; }
  function subTabs(on) {
    return el('div', { className: 'bar subtabs' }, ...[['p4', '待覆核'], ['p14', '面試'], ['p15', '備取'], ['p16', '不適合'], ['p21', '已回覆']].map(([id, name]) =>
      el('button', { type: 'button', textContent: name, className: id === on ? 'primary' : '', ariaPressed: String(id === on), onclick: () => window.showPage(id), 'data-ai': { p4: 'evidence,talent-similar', p14: 'summary,mail-polish', p15: 'mail-polish', p16: 'mail-polish' }[id] }, ...(id === 'p4' ? [qBadge()] : DEC[id] ? [decBadge(DEC[id])] : []))));
  }
  function buildDecisionPage(pid) {
    const v = DEC[pid], label = DEC_LABEL[v];
    const P = { job: el('select', { onchange: (e) => { pickJob(e.target.value); render(); } }), q: el('input', { placeholder: '姓名、技能或經歷內容', style: 'width:200px', oninput: () => render() }),
      msg: el('span', { className: 'msg' }), body: el('div'), mgr: false };
    const bar = el('div', { className: 'bar' }, el('label', {}, '職缺 ', P.job), el('label', {}, '搜尋 ', P.q), P.msg); // 「顯示 N / 共 N 位」已依使用者要求不顯示（2026-12-16）
    const page = $('#' + pid);

    page.append(el('h1', { textContent: '履歷覆核' }), subTabs(pid), bar);
    if (v === '面試') {
      P.mgrBtn = el('button', { type: 'button', textContent: '給主管的名單', title: '切換成給用人主管看的版本（不含電話、Email），再點一下回到人資版', onclick: () => { P.mgr = !P.mgr; render(); } });
      bar.append(P.mgrBtn);
      P.picked = el('span', { className: 'msg' });
      P.cmp = el('button', { textContent: CMP_ON, title: '點一下產生比較表，再點一下收起', onclick: toggleCompare });
      P.cmpout = el('div');
      P.cmpbar = el('div', { className: 'bar' }, P.picked, P.cmp, el('button', { textContent: '清除勾選', onclick: () => keepBar(() => { pick.clear(); BATCH.p14.clear(); pickMsg(); hideCompare(); return render(); }) }));
      // AI 輔助（2026-12-14）：勾選的人（最多 4 位）各 3 點重點，每點附原文；不評價、不排名
      P.aiout = el('div');
      P.cmpbar.append(window.aiBtn('summary', 'AI 重點摘要（勾選的人）', async (bt) => {
        const keys = [...BATCH.p14].slice(0, 4);
        if (!keys.length) { window.toast('請先勾選「#」欄的人（最多 4 位）'); return; }
        const x = await window.aiCall('summary', { keys }, bt);
        if (!x.ok) return;
        P.aiout.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 重點摘要（每點附履歷原文；不評價、不排名，決定仍由您做）'),
          ...x.result.people.map((p) => el('div', { style: 'margin:6px 0' }, el('b', { textContent: p.name }),
            el('ul', { style: 'margin:2px 0' }, ...(p.points.length ? p.points.map((t) => el('li', {}, t.text, el('div', { className: 'dim', textContent: '原文：「' + t.quote + '」' }))) : [el('li', { className: 'dim', textContent: 'AI 沒有提出附原文的重點' })])))),
          el('button', { textContent: '收起', onclick: () => P.aiout.replaceChildren() })));
      }));
      page.append(P.cmpout, P.cmpbar, P.aiout);
    }
    page.append(P.body);
    PG[pid] = P;
  }

  async function renderDecision() {
    const P = PG[cur], v = DEC[cur];
    const tok = ++rtok;
    const qKeys = await window.quickKeys(P.q.value);
    if (tok !== rtok) return;
    const root = P.body;
    root.replaceChildren();
    if (!data) return;
    // 職缺選單與待覆核相同（2026-12-14 依使用者要求）：還沒挑職缺就只顯示提示
    if (P.job.value === NOPICK) {
      BATCH[cur].clear();
      if (P.cmpbar) { P.cmpbar.style.display = 'none'; P.cmpout.style.display = 'none'; P.mgrBtn.classList.toggle('primary', P.mgr); }
      root.append(el('p', { className: 'msg', style: 'font-size:16px', textContent: PICK_HINT }));
      return;
    }
    const rep = cur === REP;
    // 規則設定（第 1 題 c）：給主管的面試名單可含「備取」；給主管的名單不分是否已回覆
    const inView = (c) => rep ? !!(c.decision && c.repliedAt)
      : (c.decision === v && (!c.repliedAt || P.mgr)) || (P.mgr && (window.POL || {}).managerBackup && c.decision === '備取');
    for (const k of [...BATCH[cur]]) if (!cand.has(k) || !inView(cand.get(k))) BATCH[cur].delete(k);
    batchMsg();
    if (P.cmpbar) { P.cmpbar.style.display = P.mgr ? 'none' : ''; P.cmpout.style.display = P.mgr ? 'none' : ''; /* .bar 的 display 會蓋過 hidden */ P.mgrBtn.classList.toggle('primary', P.mgr); pickMsg(); }
    const jrow = new Map(data.jobs.flatMap((j) => j.rows.map((r) => [r.key, r])));
    const f = { q: P.q.value, qKeys };
    const keep = (c) => { const d = byKey.get(c.key); return d ? window.matchResume(d, f) : !P.q.value.trim(); };
    const allOf = [...cand.values()].filter(inView);
    // 清單是空的：有輸入搜尋才說「沒有符合搜尋條件」，否則說這個職缺目前沒有人（2026-12-16 測試時發現）
    const noneMsg = () => P.q.value.trim() ? '沒有符合搜尋條件的人' : '這個職缺目前沒有' + (rep ? '已回覆的人' : '尚未回覆、標「' + v + '」的人');
    const list = allOf.filter((c) => (!P.job.value || c.jobCode === P.job.value) && keep(c));
    const score = (c) => (jrow.get(c.key) || {}).bonusCount ?? -1;
    const order = (a, b) => (v === '面試' ? score(b) - score(a) : 0) || (a.firstReceivedAt || '').localeCompare(b.firstReceivedAt || '');
    const stTxt = (c) => { const r = jrow.get(c.key); return r ? LABEL[r.status] : '未判定'; };
    const bonusTd = (c) => {
      const r = jrow.get(c.key);
      if (!r || !r.bonusTotal) return el('td', { textContent: '—' });
      return el('td', {}, window.popOn(el('span', { className: 'poplink', textContent: r.bonusCount + '/' + r.bonusTotal }), () => [el('b', { textContent: c.name + '｜加分與逐條理由' }), detail(r)], true),
        ...r.bonus.map((b) => el('div', { className: 'dim', style: 'font-size:12px', textContent: '＋' + (b.weight || 1) + ' ' + b.label })));
    };
    if (!allOf.length) { root.append(el('p', { className: 'msg', textContent: rep ? '目前沒有已回覆的人。在面試、備取、不適合頁勾「已回覆」後會移到這裡。' : '目前沒有尚未回覆、標「' + v + '」的人。在「履歷覆核」標決定後會移到這裡；勾了「已回覆」的人在「已回覆」子分頁。' })); return; }

    if (P.mgr) { // 給主管的名單（不含電話、Email），沿用原本的面試名單欄位
      const bk = !!(window.POL || {}).managerBackup, pf = (window.POL || {}).managerPortfolio !== false;
      const heads = ['職缺', '姓名', ...(bk ? ['決定'] : []), '判定', '加分', '學歷', '正職年資', '覆核備註', ...(pf ? ['作品集'] : [])];
      const widths = [13, 9, ...(bk ? [7] : []), 11, 6, 17, 11, 22, ...(pf ? [11] : [])];
      const tb = el('tbody');
      for (const c of [...list].sort((a, b) => (a.jobCode || '').localeCompare(b.jobCode || '') || order(a, b))) {
        const r = jrow.get(c.key) || {}, d = byKey.get(c.key) || {};
        tb.append(el('tr', {}, ...[c.jobTitle || '未對應職缺', c.name, ...(bk ? [c.decision] : []), stTxt(c), r.bonusTotal ? r.bonusCount + '/' + r.bonusTotal : '—', (d.education || []).join('；') || '未提供', d.fulltime || '—', c.reason, ...(pf ? [(d.portfolioUrls || []).join('\n') || '—'] : [])]
          .map((x) => el('td', { textContent: String(x ?? ''), style: 'white-space:pre-line' }))));
      }
      if (!list.length) tb.append(el('tr', {}, el('td', { colSpan: heads.length, textContent: P.q.value.trim() ? '沒有符合搜尋條件的人' : '這個職缺目前沒有標「面試」的人' })));
      // 下載檔案（2026-12-16 依使用者要求改成 PDF，原本是 CSV）：表上顯示的人與欄位，內容與畫面相同、不含電話 Email；
      // 在瀏覽器裡用 canvas 畫成 A4 橫式頁面再包成 PDF（tablePdf），不連外、不需安裝套件
      const dl = el('button', { type: 'button', className: 'primary', textContent: '下載檔案', title: '把表上的人存成 PDF，可直接寄給用人主管', disabled: !list.length, onclick: () => {
        const day = new Date(); const ymd = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
        const jn = P.job.value ? window.jobName(P.job.value) : '';
        const rows = [...tb.rows].map((tr) => [...tr.cells].map((td) => td.textContent));
        const blob = tablePdf('給主管的名單' + (jn ? '｜' + jn : ''), '製表日 ' + ymd + '　共 ' + list.length + ' 位　（不含電話、Email）', heads, rows, widths);
        const a = el('a', { href: URL.createObjectURL(blob), download: '給主管的名單_' + (jn ? jn + '_' : '') + ymd + '.pdf' });
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        if (window.toast) window.toast('已下載給主管的名單 PDF（' + list.length + ' 位）', true);
      } });
      root.append(el('div', { className: 'bar' }, dl));
      root.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, ...heads.map((t) => el('th', { textContent: t })))), tb))));
      return;
    }

    // 「複製全部…草稿（尚未回覆）」已依使用者要求移除（2026-12-16，維持移除）；草稿逐列按「…草稿」或「寄信」

    // 依職缺分表（職缺順序同評分設定；未對應職缺放最後）
    const groups = [...data.jobs.map((j) => [j.code, j.title]), ['', '未對應職缺']];
    const interview = v === '面試';
    const other = new Map(); // 人 → Map(職缺代碼 → 來源)
    const addO = (key, code, how) => { const k = personKey(key); if (!other.has(k)) other.set(k, new Map()); const m = other.get(k); if (!m.has(code)) m.set(code, how); };
    for (const j of data.jobs) for (const r of j.rows) if (r.status === 'pass') addO(r.key, j.code, '已應徵，符合');
    for (const r of data.recommended || []) if (r.tier === 'recommend') addO(r.key, r.targetJob, '沒投，建議推薦');
    const otherJobsCell = (c) => {
      const m = other.get(personKey(c.key));
      const xs = m ? [...m].filter(([code]) => code !== c.jobCode) : [];
      if (!xs.length) return el('td', { className: 'dim', textContent: '—', title: '其他職缺的必要條件沒有全部符合' });
      return el('td', {}, ...xs.map(([code, how]) => el('div', { title: how }, window.jobName(code), el('span', { className: 'dim', style: 'font-size:12px', textContent: '（' + how + '）' }))));
    };
    for (const [code, title] of groups) {
      const rows = list.filter((c) => (code ? c.jobCode === code : !data.jobs.some((j) => j.code === c.jobCode))).sort(order);
      if (!rows.length) continue;
      root.append(headRow(el('h2', { textContent: title + '：' + rows.length + ' 位' }), batchGroup()));
      const tb = el('tbody');
      rows.forEach((c, i) => {
        const r = jrow.get(c.key), d = byKey.get(c.key) || {};
        const nm = r ? nameCell(r, c, false) : el('td', {}, c.name, el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') }));
        tb.append(el('tr', {}, el('td', { title: interview ? '加分高到低，同分先投遞者先' : '依投遞先後' }, batchBox(c), String(i + 1)), nm,
          ...(rep ? [el('td', { textContent: c.decision })] : []), bonusTd(c), otherJobsCell(c),
          warnCell(c, r ? r.flags : []), stageNotesCell(c, v || c.decision),
          el('td', {}, ...(c.decision === (v || c.decision) ? [draftBtn(c, c.decision), repliedBox(c)] : []))));
      });
      // 三頁欄位相同（2026-12-11 依使用者要求：先改面試頁，備取、不適合比照）：拿掉「判定·管道·首投」「學歷／正職年資」，
      // 多「符合的其他職缺」與該頁的信件草稿欄（面試信／備取信／婉拒信）
      const heads = rep ? ['#', '姓名／聯絡', '決定', '加分', '符合的其他職缺', '提醒', '各階段備註', '信件'] : ['#', '姓名／聯絡', '加分', '符合的其他職缺', '提醒', '各階段備註', '信件'];
      const widths = rep ? [5, 15, 7, 12, 15, 12, 20, 14] : [5, 17, 14, 16, 12, 22, 14];
      root.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, el('th', {}, allBox(rows.map((c) => c.key)), '#'), ...heads.slice(1).map((t) => el('th', { textContent: t })))), tb))));
    }
    if (!list.length) root.append(el('p', { className: 'msg', textContent: noneMsg() }));
  }
  const draftText = (x) => '收件人：' + x.to + '\n主旨：' + x.subject + '\n\n' + x.body;
  // 寄信（2026-12-16 依使用者要求）：用 mailto 開啟這台電腦的郵件程式，帶入收件人、主旨與內文（去掉草稿標示行）；
  // 系統不寄信，由專員在郵件程式確認後自己按傳送
  const NL = String.fromCharCode(10);
  const stripHead = (body) => body.startsWith('【草稿') ? body.slice(body.indexOf(NL) + 1).replace(/^\s+/, '') : body;
  // 內文不放進 mailto（2026-12-16）：Windows「郵件」等程式會把網址裡的中文內文解成亂碼（主旨正常），
  // 所以只帶收件人與主旨，內文先複製到剪貼簿，由專員在內文按 Ctrl+V 貼上
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* 改用舊方法 */ }
    const ta = el('textarea', { value: t, style: 'position:fixed;left:-9999px' }); document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; } ta.remove(); return ok;
  }
  async function openMail(x) {
    if (!x.to) { say('這位應徵者沒有 Email，無法開啟郵件程式', false); return false; }
    const copied = await copyText(stripHead(x.body).replace(/\r?\n/g, String.fromCharCode(13, 10)));
    const href = 'mailto:' + encodeURIComponent(x.to) + '?subject=' + encodeURIComponent(x.subject);
    const a = el('a', { href }); document.body.append(a); a.click(); a.remove();
    window.toast(copied ? '信件內文已複製：請在郵件程式的內文按 Ctrl+V 貼上' : '無法自動複製內文，請點開信件草稿按「複製草稿」後貼上', copied);
    return true;
  }
  // 按「寄信」開啟郵件程式後自動勾「已回覆」（2026-12-16 依使用者要求）：只送 replied，不動決定與備註；已勾過就不再送
  async function mailAndMark(c, x) {
    if (!(await openMail(x))) return;
    // 成功時不顯示訊息（2026-12-16 依使用者要求）；只在失敗時提示
    if (c.repliedAt) return;
    let j;
    try { j = await (await fetch('/api/review', { method: 'POST', headers: H, body: JSON.stringify({ key: c.key, replied: true }) })).json(); } catch (e) { j = { ok: false, error: '儲存失敗：' + e }; }
    if (!j.ok) { const m = '已開啟郵件程式，但「已回覆」沒存成功：' + j.error; say(m, false); if (window.toast) window.toast(m, false); return; }
    c.repliedAt = new Date().toISOString();
    const keep = snapScroll();
    if (window.refreshBadges) window.refreshBadges();
    await load();
    restoreScroll(keep);
  }
  // 每列的「寄信」按鈕已依使用者要求移除（2026-12-16）：寄信只在點開信件草稿後的視窗裡
  // 信件草稿按鈕下方的「已回覆」（2026-12-14 依使用者要求）：勾了就停止逾期提醒，取消勾選則恢復；只改已回覆，不動決定與備註
  function repliedBox(c) {
    const cb = el('input', { type: 'checkbox', checked: !!c.repliedAt, style: 'margin:0 4px 0 0;vertical-align:-2px' });
    cb.onchange = async () => {
      cb.disabled = true;
      let j;
      try { j = await (await fetch('/api/review', { method: 'POST', headers: H, body: JSON.stringify({ key: c.key, replied: cb.checked }) })).json(); } catch (e) { j = { ok: false, error: '儲存失敗：' + e }; }
      if (!j.ok) { cb.disabled = false; cb.checked = !cb.checked; say(j.error, false); if (window.toast) window.toast(j.error, false); return; }
      const keep = snapScroll();
      if (window.refreshBadges) window.refreshBadges();
      await load();
      restoreScroll(keep);
      if (window.toast) window.toast((cb.checked ? '已勾「已回覆」：' : '已取消「已回覆」：') + c.name, true);
    };
    return el('label', { style: 'display:block;margin-top:6px;white-space:nowrap', title: '信寄出後請勾選；勾了就不再算逾期' }, cb, '已回覆',
      ...(c.repliedAt ? [el('span', { className: 'dim', style: 'font-size:12px;margin-left:4px', textContent: String(c.repliedAt).slice(5, 10) })] : []));
  }
  function draftBtn(c, decision = '不適合') {
    const name = MAIL[decision];
    const b = el('button', { textContent: name, title: '點一下在彈出視窗看' + name + '草稿，再點一下關閉' });
    return window.popOn(b, async () => {
      const j = await (await fetch('/api/decision-draft?decision=' + encodeURIComponent(decision) + '&key=' + encodeURIComponent(c.key))).json();
      if (!j.ok) return [el('div', { className: 'err', textContent: j.error })];
      const txt = draftText(j);
      const cp = el('button', { textContent: '複製草稿', onclick: async () => { const ok = window.copyText ? await window.copyText(txt) : false; say(ok ? '已複製：' + c.name + '（請到信箱貼上並自行寄出）' : '無法自動複製，請手動選取文字複製', ok); } });
      // AI 輔助（2026-12-14）：只潤飾措辭；加入原文沒有的數字或承諾字眼會被擋下。仍只能複製，系統不寄信
      const head = j.body.startsWith('【草稿') ? j.body.slice(0, j.body.indexOf(String.fromCharCode(10)) + 1) : '';
      const aiOut = el('div');
      const pol = window.aiBtn('mail-polish', 'AI 潤飾措辭', async (bt) => {
        const x = await window.aiCall('mail-polish', { subject: j.subject, body: j.body.slice(head.length).trim() }, bt);
        if (!x.ok) return;
        const t2 = draftText({ to: j.to, subject: x.result.subject, body: head + String.fromCharCode(10) + x.result.body });
        aiOut.replaceChildren(el('div', { className: 'aibox' }, window.aiNote('AI 潤飾後的版本（請逐字確認；系統不會寄信）'),
          el('button', { textContent: '用 AI 版本寄信', onclick: () => mailAndMark(c, { to: j.to, subject: x.result.subject, body: x.result.body }) }), ' ',
          el('button', { textContent: '複製 AI 版本', onclick: async () => { const ok = window.copyText ? await window.copyText(t2) : false; say(ok ? '已複製 AI 版本：' + c.name : '無法自動複製，請手動選取文字複製', ok); } }),
          el('div', { className: 'draft', textContent: t2 })));
      });
      return [el('b', { textContent: name + '草稿｜' + c.name + '（系統不會寄信，請確認後自行寄出）' }), el('div', { className: 'bar' }, cp, el('button', { textContent: '寄信', disabled: !j.to, title: '開啟這台電腦的郵件程式並勾「已回覆」，請確認後自己按傳送', onclick: () => mailAndMark(c, j) }), pol), el('div', { className: 'draft', textContent: txt }), aiOut];
    }, true);
  }

  // 跨職缺推薦／人才庫回撈勾選後標面試、備取或不適合：用 <dialog> 填理由（點到別處不會關掉）；送出後整批建立應徵紀錄並標面試
  function recInterview(decision) {
    const items = [...RECPICK.values()];
    if (!items.length) return;
    const dlg = el('dialog', { className: 'xfer' });
    const close = () => { dlg.close(); dlg.remove(); };
    const ta = el('textarea', { rows: 3, style: 'width:100%;box-sizing:border-box;font:inherit', placeholder: '例如：已電話確認有意願應徵' });
    const err = el('div', { className: 'msg err', hidden: true });
    const go = el('button', { type: 'button', className: 'primary', textContent: '建立並標為' + decision, onclick: async () => {
      if (!ta.value.trim()) { err.textContent = '請填理由'; err.hidden = false; ta.focus(); return; }
      go.disabled = true; err.hidden = true; err.textContent = '';
      let j;
      try { j = await (await fetch('/api/transfer-interview', { method: 'POST', headers: H, body: JSON.stringify({ items: items.map((x) => ({ key: x.key, jobCode: x.jobCode })), reason: ta.value, decision }) })).json(); } catch (e) { j = { ok: false, error: '送出失敗：' + e }; }
      go.disabled = false;
      if (!j.ok && !j.rebuilt) { err.textContent = j.error; err.hidden = false; return; }
      close(); RECPICK.clear();
      if (window.refreshAfterRules) await window.refreshAfterRules(); else await load();
      if (window.toast) window.toast(j.ok ? j.message : j.error, !!j.ok);
    } });
    dlg.append(el('h3', { textContent: '跨職缺推薦／人才庫回撈：' + decision + '（' + items.length + ' 位）' }),
      el('div', {}, ...items.map((x) => el('div', { textContent: '・' + x.name + ' → ' + window.jobName(x.jobCode) }))),
      el('label', {}, '理由（必填）'), ta, err,
      el('div', { className: 'row' }, el('button', { type: 'button', textContent: '取消', onclick: close }), go));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    document.body.append(dlg); dlg.showModal(); ta.focus();
  }

  let focusName = ''; // 從履歷資料庫「到履歷覆核處理」過來時，標出並捲到這個人

  async function load() {
    const [j, res, cs] = await Promise.all([(await fetch('/api/judgements')).json(), fetch('/api/resumes').then((r) => r.json()), fetch('/api/candidates').then((r) => r.json())]);
    cand = new Map((Array.isArray(cs) ? cs : []).map((c) => [c.key, c]));
    data = j.jobs ? j : null;
    byKey = new Map();
    for (const d of Array.isArray(res) ? res : []) for (const x of d.jobs) byKey.set(x.candidateKey, d);
    for (const k of [...pick.keys()]) if (!byKey.has(k)) pick.delete(k); // 重新匯入後已不存在的人取消勾選
    pickMsg();
    const sel = $('#jjob'), known = (v) => v === NOPICK || (data && data.jobs.some((x) => x.code === v));
    let selv = sel.options.length ? sel.value : NOPICK;
    if (wantFirst) {
      // 有逾期篩選時（儀表板的待辦）改選第一個「有逾期的人」的職缺，才不會跳過去看到空表（2026-12-16 測試發現）
      // 先找符合／條件待確認裡有逾期的職缺，沒有再找不符合的，並切到該子分頁
      const od = (x, fail) => x.rows.some((r) => (r.status === 'fail') === fail && !(cand.get(r.key) || {}).decision && reviewKeep(cand.get(r.key)));
      const hitMain = $('#jrv').value && data && data.jobs.find((x) => od(x, false));
      const hitFail = !hitMain && $('#jrv').value && data && data.jobs.find((x) => od(x, true));
      if (hitFail) p4Tab = 'fail';
      const hit = hitMain || hitFail;
      selv = hit ? hit.code : data && data.jobs[0] ? data.jobs[0].code : NOPICK; wantFirst = false;
    } else if (!known(selv)) selv = NOPICK;
    sel.replaceChildren(new Option('請選擇職缺', NOPICK));
    if (data) data.jobs.forEach((x) => sel.add(new Option(x.title, x.code)));
    sel.value = selv;
    for (const P of Object.values(PG)) { P.job.replaceChildren(new Option('請選擇職缺', NOPICK)); if (data) data.jobs.forEach((x) => P.job.add(new Option(x.title, x.code))); P.job.value = selv; }
    render();
  }

  const page = $('#p4main');
  page.append(el('h1', { textContent: '履歷覆核' }), subTabs('p4'),
    el('div', { className: 'bar' }, el('label', {}, '職缺 ', el('select', { id: 'jjob', onchange: (e) => { pickJob(e.target.value); render(); } })),
      el('label', {}, '判定（系統） ', el('select', { id: 'jst', onchange: render }, new Option('全部', ''), new Option('符合', 'pass'), new Option('條件待確認', 'pending'), new Option('不符合（未達）', 'fail'))),
      el('label', {}, '逾期 ', el('select', { id: 'jrv', onchange: render }, new Option('全部', ''), new Option('逾期未回覆（全部）', 'od'), new Option('逾期：本週收件', 'odw'), new Option('逾期積件：上週以前收件', 'odb'))),
      el('span', { className: 'msg', id: 'jmsg' })),
    el('div', { id: 'p4body' }));
  for (const pid of DPAGES) buildDecisionPage(pid);
  pickMsg();
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p4 = () => { cur = 'p4'; return load(); };
  for (const pid of DPAGES) window.pageHooks[pid] = () => { cur = pid; return load(); };
  window.reloadJudge = load;
  window.openNote = noteDialog;
  // 由其他頁指定職缺（''＝不指定，改選第一個職缺）；第一次進本頁前選單還沒載入，先放一個選項，load() 會保留
  function pickJob(job) {
    if (!job) { wantFirst = true; return; }
    for (const sel of jobSels()) {
      if (![...sel.options].some((o) => o.value === job)) sel.add(new Option(job === NOPICK ? '請選擇職缺' : window.jobName(job), job));
      sel.value = job;
    }
  }
  // 儀表板的卡片與待辦：切到履歷覆核並套用逾期篩選；面試／備取／不適合切到該分頁
  window.openReview = (rv) => {
    const pid = Object.keys(DEC).find((k) => DEC[k] === rv);
    if (pid) { pickJob(''); if (window.showPage) window.showPage(pid); return; }
    $('#jrv').value = ['od', 'odw', 'odb'].includes(rv) ? rv : '';
    p4Tab = 'main'; // 逾期的人在「符合條件／不符合」表，不在推薦子分頁
    pickJob(''); // 從儀表板過來：選第一個職缺（職缺選單沒有「全部」）
    if (window.showPage) window.showPage('p4');
  };
  // 履歷資料庫右側「所選候選人」的「到履歷覆核處理」：切到本頁並篩出這個人（職缺＋姓名搜尋），在這裡標決定（2026-12-09）
  window.openReviewFor = (job, name) => {
    const sel = $('#jjob');
    pickJob(job || '');
    $('#jrv').value = ''; $('#jst').value = ''; focusName = name || '';
    // 已標決定的人在該決定的分頁
    const c = [...cand.values()].find((x) => x.name === name && (!job || x.jobCode === job));
    const pid = c && (c.decision && c.repliedAt ? REP : Object.keys(DEC).find((k) => DEC[k] === c.decision));
    if (pid) { PG[pid].q.value = name || ''; }
    if (window.showPage) window.showPage(pid || 'p4');
  };
})();
