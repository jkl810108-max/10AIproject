// 「履歷覆核」分頁（2026-12-07 依使用者要求，原「判定結果」與「履歷覆核」整合成一張表）：每職缺的符合／待確認／未達、加分、逐條理由與原文引用，
// 同一列直接標決定（進面試／備取／不適合）、理由、備註、已回覆；跨職缺推薦、人才庫；勾選 2–4 位可並排比較。
// 上方「面試／備取／不適合」三個按鈕：點一下只顯示該決定的一張表（只看不改，跟上方搜尋與篩選連動），再點一下回到全部。
// 面試表＝給主管看的版本（不含電話、Email）；不適合表每列有婉拒信草稿、表上方可複製全部草稿（系統不寄信）。
(function () {
  const $ = (s) => document.querySelector(s);
  const el = (t, p = {}, ...k) => { const e = document.createElement(t); for (const [a, v] of Object.entries(p)) e[a] = v; e.append(...k); return e; };
  // 「條件待確認」＝系統的判定（履歷缺少某條必要條件的證據）；「尚未覆核」＝人資還沒標決定。兩者用不同名稱，避免混淆。
  const LABEL = { pass: '符合', pending: '條件待確認', fail: '未達' };
  const COLOR = { pass: '#1b7a2b', pending: '#a15c00', fail: '#b00020' };
  const ICON = { pass: '✔', pending: '？', fail: '✘' };
  let data = null;
  let byKey = new Map(); // 候選人鍵（職缺:電話）→ 履歷資料表那一列（同一套篩選條件）
  let cand = new Map(); // 候選人鍵 → 覆核資料（決定、理由、備註、已回覆、逾期、提醒、聯絡資料）
  let view = ''; // ''＝全部；'進面試'／'備取'／'不適合'＝只顯示該決定的一張表
  const VIEWS = [['進面試', '面試'], ['備取', '備取'], ['不適合', '不適合']];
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
      box.append(d);
    }
    box.append(el('b', { textContent: `加分條件（${r.bonusCount}/${r.bonusTotal} 分）` }));
    if (!r.bonus.length) box.append(el('div', { className: 'dim', textContent: '沒有符合的加分條件' }));
    for (const b of r.bonus) box.append(el('div', { className: 'm' }, el('b', { textContent: '＋' + (b.weight || 1) + ' ' + b.label }), htmlLine(b.evidence)));
    return box;
  }

  // 系統排序與人資決定對照（2026-12-10）：檢查排序實不實用；只看，不改任何決定
  function rankCmpBtn() {
    return window.popOn(el('button', { type: 'button', textContent: '系統排序 vs 人資決定', title: '比較系統排的順序和人資實際的決定（點一下開，再點一下關閉）' }), async () => {
      let d;
      try { d = await (await fetch('/api/rank-compare')).json(); } catch (e) { return [el('p', { className: 'err', textContent: '讀取失敗：' + e })]; }
      const pos = (x) => (x === null ? '—' : '第 ' + x);
      const rows = d.jobs.filter((j) => j.total).map((j) => el('tr', {},
        el('td', { textContent: j.title }), el('td', { textContent: j.decided + ' / ' + j.total }),
        el('td', { textContent: j.interview ? j.topHit + ' / ' + j.interview : '—', title: '系統前 N 名（N＝進面試人數）裡，人資也選進面試的人數' }),
        el('td', { textContent: pos(j.avgPos.interview) }), el('td', { textContent: pos(j.avgPos.backup) }), el('td', { textContent: pos(j.avgPos.unsuitable) })));
      const mis = d.jobs.flatMap((j) => j.mismatches.map((m) => el('li', { textContent: j.title + '｜' + m.name + '（系統第 ' + m.pos + '，' + m.status + '；人資：' + m.decision + '）：' + m.why })));
      return [el('b', { textContent: '系統排序與人資決定對照' }),
        el('div', { className: 'dim', style: 'margin:4px 0', textContent: '系統順序＝本頁「名次」排序（符合 → 條件待確認 → 未達；同層加分高者先、同分先到先排）。「前 N 名命中」：N＝人資選進面試的人數，看系統前 N 名裡有幾位人資也選了進面試；平均位置越小＝系統排得越前面。只供參考，不改任何決定。' }),
        el('table', {}, el('thead', {}, el('tr', {}, ...['職缺', '已覆核 / 全部', '前 N 名命中', '進面試平均位置', '備取平均位置', '不適合平均位置'].map((t) => el('th', { textContent: t })))), el('tbody', {}, ...rows)),
        el('b', { style: 'display:block;margin-top:8px', textContent: '排序與決定對不上的人（' + mis.length + '）' }),
        mis.length ? el('ul', { style: 'margin:4px 0' }, ...mis) : el('div', { className: 'dim', textContent: '沒有。' })];
    }, true);
  }

  function say(t, ok) { const m = $('#jmsg'); m.textContent = t; m.className = 'msg ' + (ok ? 'ok' : 'err'); }
  // 儲存後重畫表格時保留捲動位置（整頁與每張表格內的捲軸）
  function snapScroll() { return { y: window.scrollY, wraps: [...document.querySelectorAll('#p4main .wrap')].map((w) => w.scrollTop) }; }
  function restoreScroll(k) {
    const ws = [...document.querySelectorAll('#p4main .wrap')];
    ws.forEach((w, i) => { if (window.fitWrap) window.fitWrap(w); if (k.wraps[i] !== undefined) w.scrollTop = k.wraps[i]; });
    window.scrollTo(0, k.y);
  }
  // 覆核篩選：尚未決定／逾期未回覆／進面試／備取／不適合
  function reviewKeep(c) {
    const v = $('#jrv').value;
    if (!v) return true;
    if (!c) return false;
    if (v === 'todo') return !c.decision;
    if (v === 'od') return !!c.overdue;
    if (v === 'odw') return !!c.overdue && !c.overdueBacklog;
    if (v === 'odb') return !!c.overdueBacklog;
    return c.decision === v;
  }
  // 待確認條件篩選：只留卡在選定那一條必要條件（條件待確認）的人
  // 只算判定是「條件待確認」的人（已經未達的不用再電話確認）
  function pendKeep(r) { const v = $('#jpc').value; return !v || (r.status === 'pending' && r.must.some((m) => m.status === 'pending' && m.label === v)); }
  // 排序「建議先處理」：尚未覆核的符合 → 條件待確認 → 未達，已覆核的最後；同組維持原順序（名次、待確認順序、投遞先後）
  function sortRows(rows) {
    if ($('#jsort').value !== 'todo') return rows;
    const g = (r) => { const c = cand.get(r.key); if (c && c.decision) return 3; return { pass: 0, pending: 1, fail: 2 }[r.status] ?? 2; };
    return rows.map((r, i) => [r, i]).sort((a, b) => g(a[0]) - g(b[0]) || a[1] - b[1]).map((x) => x[0]);
  }
  // 判定欄：狀態標籤；條件待確認者列出卡在哪幾條（通常要電話確認）
  function statusCell(r) {
    const td = el('td', {}, badge(r.status));
    const p = r.must.filter((m) => m.status === 'pending').map((m) => m.label);
    if (r.status === 'pending' && p.length) td.append(el('div', { className: 'pendc', textContent: '需確認：' + p.join('、'), title: '履歷沒有這幾條的證據，可電話確認後再覆核' }));
    return td;
  }
  // 姓名欄：勾選框、姓名、聯絡資料、改派前的覆核紀錄
  // 這個職缺指定的「覆核時優先顯示」欄位（評分條件設定，2026-12-10）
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
  function nameCell(r, c) {
    const td = el('td', {}, pickBox(r), r.name + (r.submissions > 1 ? `（${r.submissions} 次投遞）` : ''));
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
  // 覆核欄：決定、理由（必填）、備註、已回覆、儲存；標「不適合」者可展開婉拒信草稿（系統不寄信）
  function reviewCell(c, cols) {
    const td = el('td', { className: 'rvcell' });
    if (!c) { td.append(el('span', { className: 'dim', textContent: '—' })); return td; }
    const dec = el('select', {}, ...['', '進面試', '備取', '不適合'].map((v) => new Option(v || '（未決定）', v)));
    dec.value = c.decision || '';
    const rr = (window.POL || {}).reasonRequired || 'all'; // 人資規則選項（第 6 題 a）
    const rs = el('input', { value: c.reason || '', placeholder: rr === 'all' ? '理由（必填）' : rr === 'unsuitable' ? '理由（不適合必填）' : '理由' });
    const nt = el('input', { value: c.note || '', placeholder: '備註' });
    const rp = el('input', { type: 'checkbox', checked: !!c.repliedAt, title: c.repliedAt || '' });
    // F3（2026-12-08）：錯誤訊息顯示在這一列（並捲到看得見）；儲存成功後畫面停在原位置，並跳出「已儲存」提示
    const cellMsg = el('div', { className: 'msg err rvmsg', hidden: true });
    const save = el('button', { className: 'primary', textContent: '儲存', onclick: async () => {
      const r = await fetch('/api/review', { method: 'POST', headers: H, body: JSON.stringify({ key: c.key, decision: dec.value || null, reason: rs.value, note: nt.value, replied: rp.checked }) });
      const j = await r.json();
      if (!j.ok) {
        cellMsg.textContent = j.error; cellMsg.hidden = false;
        cellMsg.scrollIntoView({ block: 'nearest' });
        if (/理由/.test(j.error)) rs.focus();
        if (window.toast) window.toast(c.name + '：' + j.error, false);
        return;
      }
      cellMsg.hidden = true;
      say('已儲存：' + c.name, true);
      if (window.refreshBadges) window.refreshBadges();
      const keep = snapScroll();
      await load();
      restoreScroll(keep);
      if (window.toast) window.toast('已儲存：' + c.name, true);
    } });
    // 兩行排版（2026-12-08 依使用者要求，列高變矮）：決定＋理由／備註＋已回覆＋儲存
    const line2 = el('div', { className: 'rvline' }, nt, el('label', {}, rp, ' 已回覆'), save);
    if (c.decision === '不適合') line2.append(draftBtn(c));
    td.append(el('div', { className: 'rvline' }, dec, rs), line2, cellMsg);
    return td;
  }

  function pickMsg(t, ok) {
    const m = $('#jpicked');
    if (t) { m.className = 'msg ' + (ok ? 'ok' : 'err'); m.textContent = t; return; }
    m.className = 'msg';
    m.textContent = pick.size ? '已勾選 ' + pick.size + ' 位：' + [...pick.values()].join('、') : '勾選姓名旁的方框（2–4 位）可並排比較';
  }
  function pickBox(r) {
    const pk = personKey(r.key);
    const cb = el('input', { type: 'checkbox', title: '勾選後可並排比較', checked: pick.has(pk), style: 'margin:0 3px 0 0;vertical-align:-2px' });
    cb.onchange = () => {
      if (cb.checked) { if (pick.size >= 4) { cb.checked = false; pickMsg('最多勾選 4 位', false); return; } pick.set(pk, r.name); } else pick.delete(pk);
      pickMsg();
      // 同一人出現在其他職缺表格時，勾選狀態一起更新
      document.querySelectorAll('#p4body input[data-pk]').forEach((x) => { if (x.dataset.pk === pk) x.checked = pick.has(pk); });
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
  function keepBar(f) { const b = $('#jcmpbar'), y = b.getBoundingClientRect().top; return Promise.resolve(f()).then(() => window.scrollBy(0, b.getBoundingClientRect().top - y)); }

  // 「並排比較」按鈕：點一下產生比較表，再點一下收起（按鈕文字跟著變）
  const CMP_ON = '生成比較圖', CMP_OFF = '收起比較圖';
  function hideCompare() { $('#jcmpout').replaceChildren(); $('#jcmp').textContent = CMP_ON; }
  function toggleCompare() {
    if ($('#jcmpout').children.length) { keepBar(hideCompare); return; }
    if (pick.size < 2) { pickMsg('請勾選 2 到 4 位', false); return; }
    keepBar(() => renderCompare($('#jcmpout'), [...pick.keys()], $('#jq').value).then(() => { if ($('#jcmpout').children.length) $('#jcmp').textContent = CMP_OFF; }));
  }

  let rtok = 0;
  async function render() {
    const tok = ++rtok;
    const qKeys = await window.quickKeys($('#jq').value); // 搜尋框與「進階搜尋」同一套比對（伺服器端）
    if (tok !== rtok) return; // 打字很快時，只畫最後一次
    const root = $('#p4body');
    root.replaceChildren();
    if (!data) return;
    const job = $('#jjob').value, st = $('#jst').value;
    const f = filters(), ch = f.ch, active = Object.entries(f).some(([k, v]) => k !== 'yu' && String(v).trim());
    f.qKeys = qKeys;
    f.ch = ''; // 管道看這個職缺本身的投遞管道（r.channels），不看此人其他職缺的
    const keep = (key, channels) => {
      if (ch && !(channels || []).includes(ch)) return false;
      const d = byKey.get(key);
      return d ? window.matchResume(d, f) : !active;
    };
    $('#jrv').disabled = !!view;
    $('#jcmpbar').hidden = !!view; $('#jcmpout').hidden = !!view; // 三張單一表沒有勾選框，不顯示並排比較
    document.querySelectorAll('#jviews button').forEach((b) => b.classList.toggle('primary', b.dataset.v === view));
    if (view) { renderDecision(root, job, st, keep); return; }
    let shown = 0, total = 0;
    root.append(el('p', { className: 'msg', textContent: `規則版本 ${data.rulesVersion}（暫定）。「判定」是系統依必要條件算的：符合／條件待確認（履歷缺少證據，例如出差、駕照要電話確認）／未達；「覆核」是人資的決定，還沒標的就是「尚未覆核」。加分條件每條預設 1 分（可在評分條件設定改權重），只用來排序，分數高者先，同分依投遞時間先到先排。履歷沒寫＝待確認；不產生淘汰，未達也保留紀錄。篩選條件只影響「顯示哪些人」，不改變判定與名次。` }));
    for (const j of data.jobs) {
      if (job && j.code !== job) continue;
      total += j.rows.length;
      const rows = sortRows(j.rows.filter((r) => (!st || r.status === st) && pendKeep(r) && keep(r.key, r.channels) && reviewKeep(cand.get(r.key))));
      shown += rows.length;
      if (!rows.length && $('#jpc').value) continue; // 用「待確認條件」篩選時，沒有人的職缺不列（只看要打電話的人）
      const head = el('h2', { textContent: j.title });
      if (j.closed) head.append(el('span', { className: 'warn', style: 'font-size:13px;cursor:default', textContent: '［已關閉：不接受其他職缺的推薦］' }));
      head.append(el('small', { textContent: `　符合 ${j.counts.pass}｜條件待確認 ${j.counts.pending}｜未達 ${j.counts.fail}` + (rows.length !== j.rows.length ? `｜篩選後顯示 ${rows.length} 位` : '') + '　' }));
      const rule = data.rules[j.code];
      head.append(window.popOn(el('span', { className: 'poplink', textContent: '▸ 看這個職缺的規則', style: 'font-weight:normal;font-size:12px' }),
        () => [el('b', { textContent: j.title + '｜評分規則' }), el('div', { textContent: '必要：' + rule.must.join('；') }), el('div', { textContent: '加分：' + (rule.bonus.join('；') || '—') })]));
      root.append(head);
      const tb = el('tbody');
      for (const r of rows) {
        const c = cand.get(r.key);
        const rk = r.rank ?? (r.pendingRank ? '待' + r.pendingRank : '');
        tb.append(el('tr', {}, el('td', { textContent: rk, title: r.rank ? '名次（只給符合者）' : r.pendingRank ? '條件待確認中的順序（不是名次）：確認後才會有正式名次' : '' }), nameCell(r, c),
          el('td', { textContent: r.channels.join('、') + ' · ' + r.firstReceivedAt.slice(5, 10) }), statusCell(r), el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }),
          el('td', {}, window.popOn(el('span', { className: 'poplink', textContent: '▸ ' + r.must.map((m) => ICON[m.status]).join(' ') + '　看逐條理由' }), () => [el('b', { textContent: r.name + '｜' + j.title + '｜逐條理由' }), detail(r)], true)),
          warnCell(c, r.flags), reviewCell(c, 8)));
      }
      root.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([5, 15, 9, 8, 5, 14, 12, 32], el('thead', {}, el('tr', {}, ...['名次', '姓名／聯絡', '管道·首投', '判定', '加分', '必要條件／理由', '提醒', '覆核（人資）：決定・理由・備註'].map((t) => el('th', { textContent: t })))), tb))));
      if (!rows.length) tb.append(el('tr', {}, el('td', { colSpan: 8, textContent: '沒有符合條件的人' })));
    }
    // 沒有判定結果的履歷（未對應職缺或尚未評分）也要能覆核，不可消失
    const judged = new Set(data.jobs.flatMap((j) => j.rows.map((r) => r.key)));
    const orphan = [...cand.values()].filter((c) => !judged.has(c.key) && (!job || c.jobCode === job) && !st && !$('#jpc').value && keep(c.key, c.channels) && reviewKeep(c));
    if (orphan.length) {
      root.append(el('h2', { textContent: `無法判定的履歷（未對應職缺或尚未評分）：${orphan.length} 位` }));
      const tb0 = el('tbody');
      for (const c of orphan) tb0.append(el('tr', {}, el('td', {}, c.name, el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') })),
        el('td', { textContent: c.jobTitle || '未對應職缺' }), el('td', { textContent: c.channels.join('、') + ' · ' + c.firstReceivedAt.slice(5, 10) }), warnCell(c, []), reviewCell(c, 5)));
      root.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable([16, 16, 12, 22, 34], el('thead', {}, el('tr', {}, ...['姓名／聯絡', '應徵職缺', '管道·首投', '提醒', '覆核（人資）：決定・理由・備註'].map((t) => el('th', { textContent: t })))), tb0))));
      shown += orphan.length; total += orphan.length;
    }
    $('#jcount').textContent = `顯示 ${shown} / 共 ${total} 位`;
    const recs = data.recommended.filter((r) => (!job || r.targetJob === job) && keep(r.key, (byKey.get(r.key) || {}).channels));
    root.append(el('h2', { textContent: '跨職缺推薦（另列，不計入該職缺的符合人數）' }));
    root.append(el('p', { className: 'msg', textContent: '這些人沒有投該職缺。「建議推薦」＝該職缺的必要條件全部符合；「可能適合」＝沒有未達、但有條件待確認（且至少一條已符合，暫定）。每條都附履歷原文引用。' }));
    const POL = window.POL || {};
    const consent = () => POL.consent === 'beforeContact' ? root.append(el('p', { className: 'msg err', textContent: '⚠ 依人資規則選項：主動聯絡這些人之前，請先徵得本人同意。' })) : null;
    if (POL.crossJob === false) root.append(el('p', { className: 'msg', textContent: '依人資規則選項：不拿應徵者資料比對他沒投的職缺，所以不產生跨職缺推薦。' }));
    else consent();
    const title = (code) => (data.jobs.find((j) => j.code === code) || {}).title || '';
    // 每條必要條件：狀態、理由，並直接列出第一段原文引用；其餘依據可展開
    const reasonCell = (r) => el('td', {}, ...r.must.map((m) => el('div', { className: 'm' },
      el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }),
      ...m.evidence.slice(0, 1).map(htmlLine))),
      window.popOn(el('span', { className: 'poplink', textContent: '▸ 看全部依據與加分' }), () => [el('b', { textContent: r.name + '｜全部依據與加分' }), detail({ rankReason: '', must: r.must, bonus: r.bonus, bonusCount: r.bonusCount, bonusTotal: r.bonusTotal })], true));
    if (POL.crossJob !== false) for (const [tier, label, empty] of [['recommend', '建議推薦（必要條件全符合）', '目前沒有建議推薦'], ['possible', '可能適合（有條件待確認、無未達）', '目前沒有可能適合的人']]) {
      const list = recs.filter((r) => r.tier === tier);
      root.append(el('h3', { textContent: `${label}：${list.length} 筆` }));
      const tb2 = el('tbody');
      for (const r of list) tb2.append(el('tr', {}, el('td', { textContent: r.name }), el('td', { textContent: '應徵：' + r.appliedJobs.map((c) => title(c) || c).join('、') }),
        el('td', { textContent: title(r.targetJob) || r.targetJob }), el('td', { textContent: r.bonusCount + '/' + r.bonusTotal }), reasonCell(r)));
      if (!list.length) tb2.append(el('tr', {}, el('td', { colSpan: 5, textContent: empty })));
      root.append(el('div', { className: 'wrap' }, window.fxTable([10, 17, 15, 6, 52], el('thead', {}, el('tr', {}, ...['姓名', '原應徵', '推薦職缺', '加分', '理由與原文引用'].map((t) => el('th', { textContent: t })))), tb2)));
    }

    // 人才庫回撈（暫定）：曾標備取／不適合、目前符合其他開放中職缺的人
    const talent = (data.talent || []).filter((r) => (!job || r.targetJob === job) && keep(r.key, (byKey.get(r.key) || {}).channels));
    if (POL.talentPool === false) { root.append(el('h2', { textContent: '人才庫回撈' }), el('p', { className: 'msg', textContent: '依人資規則選項：備取、不適合的人不再找回來，所以不列人才庫、也不提醒。' })); return; }
    root.append(el('h2', { textContent: `人才庫回撈：${talent.length} 筆` }));
    consent();
    root.append(el('p', { className: 'msg', textContent: `曾被您標「${(data.talentDecisions || []).join('」或「')}」的人，目前符合其他開放中職缺的全部必要條件（暫定）。在「評分條件設定」重新開放職缺或修改條件時，若有人因此變成符合，也會主動提醒。只提醒，不會改動您先前的決定與理由。` }));
    const tb3 = el('tbody');
    for (const r of talent) tb3.append(el('tr', {}, el('td', { textContent: r.name }),
      el('td', {}, ...r.previous.map((p) => el('div', { textContent: title(p.job) + '：' + p.decision + (p.reason ? '（' + p.reason + '）' : '') }))),
      el('td', { textContent: title(r.targetJob) || r.targetJob }),
      el('td', {}, ...r.must.map((m) => el('div', { className: 'm' }, el('span', { textContent: ICON[m.status] + ' ', style: `color:${COLOR[m.status]};font-weight:bold` }), el('b', { textContent: m.label }), el('span', { textContent: '　' + m.reason }), ...m.evidence.slice(0, 1).map(htmlLine)))),
      el('td', {}, el('button', { type: 'button', textContent: '轉介…', title: '產生詢問意願的信件草稿；對方同意後建立這個職缺的應徵紀錄', onclick: () => window.openTransfer({ key: r.key, name: r.name, job: r.targetJob, applied: ((byKey.get(r.key) || {}).jobs || []).map((x) => x.code) }) }))));
    if (!talent.length) tb3.append(el('tr', {}, el('td', { colSpan: 5, textContent: '目前沒有。標過備取或不適合的人，若符合其他開放中的職缺，會出現在這裡。' })));
    root.append(el('div', { className: 'wrap' }, window.fxTable([10, 25, 14, 42, 9], el('thead', {}, el('tr', {}, ...['姓名', '先前的決定（理由）', '目前符合的職缺', '必要條件與原文引用', '轉介'].map((t) => el('th', { textContent: t })))), tb3)));
    const xb = el('div'); root.append(xb); if (window.renderTransfers) window.renderTransfers(xb);
  }

  // 面試／備取／不適合：一張表、只看不改；跟上方職缺、判定狀態、搜尋與篩選連動
  function renderDecision(root, job, st, keep) {
    const jrow = new Map(data.jobs.flatMap((j) => j.rows.map((r) => [r.key, r])));
    // 人資規則選項（第 1 題 c）：給主管的面試名單可含「備取」
    const inView = (c) => c.decision === view || (view === '進面試' && (window.POL || {}).managerBackup && c.decision === '備取');
    const list = [...cand.values()].filter((c) => inView(c) && (!job || c.jobCode === job) && (!st || (jrow.get(c.key) || {}).status === st) && (!$('#jpc').value || (jrow.has(c.key) && pendKeep(jrow.get(c.key)))) && keep(c.key, c.channels))
      .sort((x, y) => (x.jobCode || '').localeCompare(y.jobCode || '') || ((jrow.get(x.key) || {}).rank ?? 999) - ((jrow.get(y.key) || {}).rank ?? 999) || x.firstReceivedAt.localeCompare(y.firstReceivedAt));
    const all = [...cand.values()].filter(inView).length;
    $('#jcount').textContent = `顯示 ${list.length} / 共 ${all} 位`;
    const label = VIEWS.find((x) => x[0] === view)[1];
    const stTxt = (c) => { const r = jrow.get(c.key); return r ? LABEL[r.status] + (r.rank ? '（第 ' + r.rank + ' 名）' : '') : '未判定'; };
    const res = (c) => byKey.get(c.key) || {};
    root.append(el('h2', { textContent: label + '：' + list.length + ' 位' + (list.length !== all ? '（篩選後；共 ' + all + ' 位）' : '') }));
    let heads, widths, rowOf;
    if (view === '進面試') {
      root.append(el('p', { className: 'msg', textContent: '這張表是給用人主管看的版本：不含電話、Email，也不含任何受保護的個人屬性（系統不保存）。要改決定請點「面試」回到全部再改。' }));
      // 人資規則選項（第 1 題 c、d）：可加「備取」（另列決定欄）、可不列作品集
      const bk = !!(window.POL || {}).managerBackup, pf = (window.POL || {}).managerPortfolio !== false;
      heads = ['職缺', '姓名', ...(bk ? ['決定'] : []), '判定', '加分', '學歷', '正職年資', '理由', ...(pf ? ['作品集'] : [])];
      widths = [13, 9, ...(bk ? [7] : []), 11, 6, 17, 11, 22, ...(pf ? [11] : [])];
      rowOf = (c) => { const r = jrow.get(c.key) || {}, d = res(c); return [c.jobTitle || '未對應職缺', c.name, ...(bk ? [c.decision] : []), stTxt(c), r.bonusTotal ? r.bonusCount + '/' + r.bonusTotal : '—', (d.education || []).join('；') || '未提供', d.fulltime || '—', c.reason, ...(pf ? [(d.portfolioUrls || []).join('\n') || '—'] : [])]; };
    } else {
      heads = ['職缺', '姓名／聯絡', '判定', '加分', '理由', '備註', '已回覆'];
      widths = view === '不適合' ? [12, 18, 10, 6, 20, 12, 8, 14] : [13, 20, 11, 6, 24, 16, 10];
      rowOf = (c) => { const r = jrow.get(c.key) || {}; return [c.jobTitle || '未對應職缺', el('td', {}, c.name, el('br'), el('small', { className: 'dim', textContent: [c.phone, c.email].filter(Boolean).join(' ') })), stTxt(c), r.bonusTotal ? r.bonusCount + '/' + r.bonusTotal : '—', c.reason, c.note || '—', c.repliedAt ? '✔ ' + c.repliedAt.slice(5, 10) : '尚未'] };
    }
    if (view === '不適合') {
      heads = [...heads, '婉拒信草稿'];
      const base = rowOf;
      rowOf = (c) => [...base(c), el('td', {}, draftBtn(c))];
      // 複製全部草稿：只複製目前表上（跟搜尋連動）的人；預設略過已勾「已回覆」者
      const incl = el('input', { type: 'checkbox', id: 'jdincl' });
      const msg = el('span', { className: 'msg', id: 'jdmsg' });
      const copyAll = el('button', { id: 'jdcopy', textContent: '複製全部草稿（尚未回覆）', title: '只複製表上顯示的人；預設略過已勾「已回覆」者，避免重複寄信', onclick: async () => {
        const keys = new Set(list.filter((c) => incl.checked || !c.repliedAt).map((c) => c.key));
        if (!keys.size) { msg.className = 'msg err'; msg.textContent = list.length ? '表上的人都已勾「已回覆」，沒有要複製的草稿（要重寄請勾「含已回覆」）' : '沒有草稿'; return; }
        const j = await (await fetch('/api/rejection-drafts')).json();
        const ds = (Array.isArray(j) ? j : []).filter((x) => keys.has(x.key));
        const ok = window.copyText ? await window.copyText(ds.map(draftText).join('\n\n==========\n\n')) : false;
        msg.className = 'msg ' + (ok ? 'ok' : 'err');
        msg.textContent = ok ? '已複製 ' + ds.length + ' 封草稿' + (list.length - ds.length ? '（略過已回覆 ' + (list.length - ds.length) + ' 封）' : '') + '（系統不會寄信，請自行寄出）' : '無法自動複製，請逐列按「婉拒信草稿」後複製';
      } });
      root.append(el('div', { className: 'bar' }, copyAll, el('label', {}, incl, ' 含已回覆'), msg));
      root.append(el('p', { className: 'msg', textContent: '系統不會寄出任何信件。請逐封確認內容後，複製到您的信箱自行寄出；寄出後在「全部」勾「已回覆」。草稿不含內部判斷理由。' }));
    }
    const tb = el('tbody');
    for (const c of list) tb.append(el('tr', {}, ...rowOf(c).map((x) => (x instanceof Node && x.tagName === 'TD' ? x : el('td', { textContent: String(x), style: 'white-space:pre-line' })))));
    if (!list.length) tb.append(el('tr', {}, el('td', { colSpan: heads.length, textContent: all ? '沒有符合上方搜尋條件的人' : '目前沒有標「' + view + '」的人' })));
    root.append(window.fit8(el('div', { className: 'wrap' }, window.fxTable(widths, el('thead', {}, el('tr', {}, ...heads.map((t) => el('th', { textContent: t })))), tb))));
  }
  const draftText = (x) => '收件人：' + x.to + '\n主旨：' + x.subject + '\n\n' + x.body;
  function draftBtn(c) {
    const b = el('button', { textContent: '婉拒信草稿', title: '點一下在彈出視窗看草稿，再點一下關閉' });
    return window.popOn(b, async () => {
      const j = await (await fetch('/api/rejection-draft?key=' + encodeURIComponent(c.key))).json();
      if (!j.ok) return [el('div', { className: 'err', textContent: j.error })];
      const txt = draftText(j);
      const cp = el('button', { textContent: '複製這封', onclick: async () => { const ok = window.copyText ? await window.copyText(txt) : false; say(ok ? '已複製：' + c.name + '（請到信箱貼上並自行寄出）' : '無法自動複製，請手動選取文字複製', ok); } });
      return [el('b', { textContent: '婉拒信草稿｜' + c.name + '（系統不會寄信，請確認後自行寄出）' }), el('div', { className: 'bar' }, cp), el('div', { className: 'draft', textContent: txt })];
    }, true);
  }

  // 與「履歷資料表」相同的篩選條件（比對規則共用 window.matchResume）
  const filters = () => ({ q: $('#jq').value, ch: $('#jch').value, yr: window.checkYears($('#jyr')), yu: $('#jyu').checked, cs: $('#jcs').value, ck: $('#jcert').value, lk: $('#jlang').value, st: $('#jsal').value, lo: $('#jsmin').value, hi: $('#jsmax').value });
  function salaryUi() {
    const on = ['月薪', '時薪'].includes($('#jsal').value);
    $('#jsmin').disabled = !on; $('#jsmax').disabled = !on;
    if (!on) { $('#jsmin').value = ''; $('#jsmax').value = ''; }
  }

  async function load() {
    const [j, res, cs] = await Promise.all([(await fetch('/api/judgements')).json(), fetch('/api/resumes').then((r) => r.json()), fetch('/api/candidates').then((r) => r.json())]);
    cand = new Map((Array.isArray(cs) ? cs : []).map((c) => [c.key, c]));
    data = j.jobs ? j : null;
    byKey = new Map();
    for (const d of Array.isArray(res) ? res : []) for (const x of d.jobs) byKey.set(x.candidateKey, d);
    for (const k of [...pick.keys()]) if (!byKey.has(k)) pick.delete(k); // 重新匯入後已不存在的人取消勾選
    pickMsg();
    const sel = $('#jjob'), cur = sel.value;
    sel.replaceChildren(new Option('全部', ''));
    if (data) data.jobs.forEach((x) => sel.add(new Option(x.title, x.code)));
    sel.value = cur;
    // 待確認條件選單：列出「條件待確認」的人卡在哪一條必要條件（附人數），方便批次電話確認
    const pc = $('#jpc'), pv = pc.value, cnt = new Map();
    for (const jb of data ? data.jobs : []) for (const r of jb.rows) if (r.status === 'pending') for (const m of r.must) if (m.status === 'pending') cnt.set(m.label, (cnt.get(m.label) || 0) + 1);
    pc.replaceChildren(new Option('全部', ''), ...[...cnt].sort((a, b) => b[1] - a[1]).map(([l, n]) => new Option(l + '（' + n + '）', l)));
    pc.value = [...cnt.keys()].includes(pv) ? pv : '';
    const cc = $('#jch'), cv = cc.value;
    cc.replaceChildren(new Option('全部', ''));
    [...new Set((Array.isArray(res) ? res : []).flatMap((d) => d.channels))].sort().forEach((x) => cc.add(new Option(x, x)));
    cc.value = cv;
    render();
  }

  const num = (id, w, step) => el('input', { id, type: 'number', min: 0, step: step || 'any', style: `width:${w}px`, oninput: render });
  const txt = (id, ph, w) => el('input', { id, placeholder: ph, style: `width:${w}px`, oninput: render });
  const page = $('#p4main');
  page.append(el('h1', { textContent: '履歷覆核' }),
    el('div', { className: 'bar' }, el('label', {}, '職缺 ', el('select', { id: 'jjob', onchange: render })),
      el('label', {}, '判定（系統） ', el('select', { id: 'jst', onchange: render }, new Option('全部', ''), new Option('符合', 'pass'), new Option('條件待確認', 'pending'), new Option('未達', 'fail'))),
      el('label', { title: '只看卡在這一條必要條件的人（條件待確認），方便一次電話確認' }, '待確認條件 ', el('select', { id: 'jpc', onchange: render, style: 'max-width:170px' }, new Option('全部', ''))),
      el('label', {}, '覆核（人資） ', el('select', { id: 'jrv', onchange: render }, new Option('全部', ''), new Option('尚未覆核', 'todo'), new Option('逾期未回覆（全部）', 'od'), new Option('逾期：本週收件', 'odw'), new Option('逾期積件：上週以前收件', 'odb'), new Option('進面試', '進面試'), new Option('備取', '備取'), new Option('不適合', '不適合'))),
      el('label', { title: '建議先處理：尚未覆核的「符合」→「條件待確認」→「未達」，已覆核的排最後；同組內維持原本順序' }, '排序 ', el('select', { id: 'jsort', onchange: render }, new Option('名次', ''), new Option('建議先處理', 'todo'))),
      el('label', {}, '搜尋 ', txt('jq', '姓名、技能或經歷內容', 180)), el('span', { id: 'jviews', className: 'bar', style: 'margin:0' }, ...VIEWS.map(([v, label]) => { const b = el('button', { textContent: label, title: '點一下只顯示標「' + v + '」的人（一張表，跟上方搜尋連動），再點一下回到全部', onclick: () => { view = view === v ? '' : v; render(); } }); b.dataset.v = v; return b; })), rankCmpBtn(), el('span', { className: 'msg', id: 'jcount' }), el('span', { className: 'msg', id: 'jmsg' })),
    el('div', { className: 'bar filters' },
      el('label', {}, '管道 ', el('select', { id: 'jch', onchange: render }, new Option('全部', ''))),
      el('label', {}, '正職年資至少 ', num('jyr', 64, 0.5), ' 年'),
      el('label', {}, el('input', { type: 'checkbox', id: 'jyu', onchange: render }), ' 含年資不明者'),
      el('label', {}, '證照 ', el('select', { id: 'jcs', onchange: render }, new Option('不限', ''), new Option('有證照', 'has'), new Option('無證照', 'none')), txt('jcert', '關鍵字，如 TOC-QA', 130)),
      el('label', {}, '語言 ', txt('jlang', '如 英文、日文', 110)),
      el('label', {}, '期望薪資 ', el('select', { id: 'jsal', onchange: () => { salaryUi(); render(); } }, new Option('全部', ''), new Option('月薪', '月薪'), new Option('時薪', '時薪'), new Option('面議', '面議'), new Option('未填', '未填')),
        ' ', num('jsmin', 80), ' ～ ', num('jsmax', 80)),
      el('button', { textContent: '重設條件', onclick: () => { for (const id of ['jjob', 'jst', 'jpc', 'jrv', 'jsort', 'jq', 'jch', 'jyr', 'jcs', 'jcert', 'jlang', 'jsal', 'jsmin', 'jsmax']) $('#' + id).value = ''; $('#jyu').checked = false; salaryUi(); render(); } })),
    el('div', { id: 'jcmpout' }),
    el('div', { className: 'bar', id: 'jcmpbar' }, el('span', { className: 'msg', id: 'jpicked' }),
      el('button', { id: 'jcmp', textContent: CMP_ON, title: '點一下產生比較表，再點一下收起', onclick: toggleCompare }),
      el('button', { textContent: '清除勾選', onclick: () => keepBar(() => { pick.clear(); pickMsg(); hideCompare(); return render(); }) })),
    el('div', { id: 'p4body' }));
  pickMsg();
  $('#jsmin').placeholder = '最低'; $('#jsmax').placeholder = '最高';
  salaryUi();
  window.pageHooks = window.pageHooks || {};
  window.pageHooks.p4 = load;
  window.reloadJudge = load;
  // 儀表板的卡片與待辦：切到履歷覆核並套用「覆核」篩選（回到全部表格）
  window.openReview = (rv) => { $('#jrv').value = rv || ''; view = ''; if (window.showPage) window.showPage('p4'); };
  // 履歷資料表右側「所選候選人」的「到履歷覆核處理」：切到本頁並篩出這個人（職缺＋姓名搜尋），在這裡標決定（2026-12-09）
  window.openReviewFor = (job, name) => {
    const sel = $('#jjob');
    if (job && ![...sel.options].some((o) => o.value === job)) sel.add(new Option(window.jobName(job), job)); // 第一次進本頁前選單還沒載入，先放一個，load() 會保留
    sel.value = job || ''; $('#jq').value = name || ''; $('#jrv').value = ''; $('#jst').value = ''; view = '';
    if (window.showPage) window.showPage('p4');
  };
})();
