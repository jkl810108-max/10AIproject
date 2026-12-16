// 從信箱匯入（2026-12-15 依使用者要求；後端 src/mailbox.ts）：在「郵件匣 → 匯入資料」填好信箱資料，按「測試連線」確認後儲存，
// 之後按「立即從信箱匯入」（或設定自動間隔）。只讀指定資料夾，不改信箱裡的信；密碼存在這台電腦，不會顯示。
(function () {
  const host = $('#mbox');
  if (!host) return;
  const H = { 'X-Requested-By': 'recruit-ui', 'Content-Type': 'application/json' };
  const post = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(body ?? {}) }); return r.json(); };

  const inp = (type, w, extra) => el('input', { type, style: 'width:' + w, autocomplete: 'off', spellcheck: false, ...extra });
  const f = {
    host: inp('text', '210px', { placeholder: '例如 imap.gmail.com' }),
    port: inp('number', '80px', { min: 1, max: 65535 }),
    security: el('select', {}, el('option', { value: 'ssl', textContent: 'ssl（通常 993）' }), el('option', { value: 'starttls', textContent: 'starttls（通常 143）' }), el('option', { value: 'none', textContent: '不加密（只限這台電腦的測試信箱）' })),
    user: inp('text', '210px', { placeholder: '信箱帳號（Email）', autocomplete: 'username' }),
    password: inp('password', '190px', { autocomplete: 'new-password' }),
    folder: el('select', { style: 'min-width:160px' }, el('option', { value: 'INBOX', textContent: 'INBOX' })),
    sinceDays: inp('number', '70px', { min: 1, max: 3650 }),
    maxPerRun: inp('number', '70px', { min: 1, max: 2000 }),
    autoEveryMin: inp('number', '70px', { min: 0, max: 1440 }),
    allowSelfSigned: el('input', { type: 'checkbox' }),
    enabled: el('input', { type: 'checkbox' }),
  };
  const msg = el('div', { className: 'msg', style: 'margin-top:6px;white-space:pre-wrap' });
  const last = el('div', { className: 'dim', style: 'margin:4px 0' });
  const say = (t, ok) => { msg.textContent = t || ''; msg.className = 'msg ' + (ok ? 'ok' : 'err'); };
  const btn = (text, cls, fn) => el('button', { type: 'button', className: cls || '', textContent: text, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (err) { say(String(err), false); } b.disabled = false; } });
  const lab = (t, ...k) => el('label', { style: 'margin-right:12px' }, t + ' ', ...k);

  const setFolders = (folders, cur) => {
    const list = folders && folders.length ? folders : [{ raw: cur || 'INBOX', label: cur || 'INBOX' }];
    if (cur && !list.some((x) => x.raw === cur)) list.unshift({ raw: cur, label: cur });
    f.folder.replaceChildren(...list.map((x) => el('option', { value: x.raw, textContent: x.label, selected: x.raw === cur })));
  };
  const draw = (s) => {
    const c = s.config;
    f.host.value = c.host; f.port.value = c.port; f.security.value = c.security; f.user.value = c.user;
    f.password.value = ''; f.password.placeholder = c.hasPassword ? '已儲存（留白＝不改）' : '';
    setFolders(null, c.folder);
    f.sinceDays.value = c.sinceDays; f.maxPerRun.value = c.maxPerRun; f.autoEveryMin.value = c.autoEveryMin;
    f.allowSelfSigned.checked = c.allowSelfSigned; f.enabled.checked = c.enabled;
    const r = s.state && s.state.lastRun;
    last.textContent = r ? '上次拉取：' + r.at.slice(0, 16).replace('T', ' ') + '（' + (r.ok ? '成功' : '失敗') + '）' + r.message : '還沒有從信箱拉取過。';
  };
  const read = () => ({
    host: f.host.value.trim(), port: Number(f.port.value), security: f.security.value, user: f.user.value.trim(),
    ...(f.password.value ? { password: f.password.value } : {}), folder: f.folder.value || 'INBOX',
    sinceDays: Number(f.sinceDays.value), maxPerRun: Number(f.maxPerRun.value), autoEveryMin: Number(f.autoEveryMin.value),
    allowSelfSigned: f.allowSelfSigned.checked, enabled: f.enabled.checked,
  });
  const load = async () => { try { draw(await (await fetch('/api/mailbox')).json()); } catch (e) { say('讀取信箱設定失敗：' + e, false); } };

  const test = btn('測試連線', '', async () => {
    say('連線中…', true);
    const j = await post('/api/mailbox-test', read());
    if (j.ok) { setFolders(j.folders, f.folder.value); say(j.message + '請在「資料夾」選要抓的資料夾，再按「儲存設定」。', true); } else say(j.message, false);
  });
  const save = btn('儲存設定', 'primary', async () => {
    const j = await post('/api/mailbox-config', read());
    if (j.ok) { draw(j); say(j.message, true); } else say(j.message, false);
  });
  const sync = btn('立即從信箱匯入', 'primary', async () => {
    say('從信箱拉取中，請稍候…', true);
    const j = await post('/api/mailbox-sync');
    if (j.config) draw(j);
    say(j.message, !!j.ok);
    if (j.ok && j.fetched && window.refreshAfterRules) await window.refreshAfterRules();
  });
  const reset = btn('重設進度', '', async () => {
    if (!(await ask('重設後，下次會從「最近 N 天」重新抓；已匯入的信不會重複。確定？'))) return;
    const j = await post('/api/mailbox-reset');
    if (j.ok) { draw(j); say(j.message, true); } else say(j.message, false);
  });

  host.append(
    el('summary', { textContent: '從信箱匯入' }),
    el('div', { style: 'padding:6px 0' },
      el('div', { className: 'bar' }, lab('主機', f.host), lab('連接埠', f.port), lab('加密', f.security)),
      el('div', { className: 'bar' }, lab('帳號', f.user), lab('密碼', f.password)),
      el('div', { className: 'bar' }, lab('資料夾', f.folder), lab('第一次抓最近', f.sinceDays, ' 天'), lab('每次最多', f.maxPerRun, ' 封'), lab('自動間隔', f.autoEveryMin, ' 分鐘（0＝只在開啟系統時匯入）')),
      el('div', { className: 'bar' }, lab('接受自簽憑證', f.allowSelfSigned), lab('啟用信箱匯入', f.enabled)),
      el('div', { className: 'bar' }, test, save, sync, reset),
      last, msg));
  window.pageHooks = window.pageHooks || {};
  const prev = window.pageHooks.p3;
  window.pageHooks.p3 = async () => { if (prev) await prev(); await load(); };
  load();
})();
