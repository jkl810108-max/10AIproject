// 登入畫面（2026-12-16 依使用者要求）：沒登入時所有頁面都先到這裡。第一次使用（還沒有帳號）顯示「建立帳號」。
// 獨立的一頁：樣式與程式都內嵌、不連外；配色同系統的森林綠主題。字串裡不可出現反引號與錢字號加大括號。
export const LOGIN_PAGE = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登入｜履歷篩選系統</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#ECF4ED;font-family:"Microsoft JhengHei","Noto Sans TC",sans-serif;color:#213D33}
.card{width:min(380px,92vw);background:#FBFDF9;border:1px solid #CBDED2;border-radius:16px;box-shadow:0 10px 30px rgba(23,60,47,.12);padding:30px 30px 24px}
.brand{display:flex;align-items:center;gap:12px;margin-bottom:22px}.logo{width:42px;height:42px;border-radius:11px;background:#173C2F;display:flex;align-items:center;justify-content:center}
.logo svg{width:24px;height:24px}.brand b{display:block;font-size:19px}.brand small{color:#4C6658;font-size:12px}
h1{font-size:17px;margin:0 0 4px}.sub{color:#4C6658;font-size:13px;margin:0 0 16px;line-height:1.6}
label{display:block;font-size:13px;color:#4C6658;margin:12px 0 5px}input{width:100%;padding:10px 12px;border:1px solid #CBDED2;border-radius:9px;font:inherit;font-size:15px;background:#fff;color:#213D33}
input:focus{outline:2px solid #236C4D;outline-offset:1px;border-color:#236C4D}
button{width:100%;margin-top:20px;padding:11px;border:0;border-radius:9px;background:#236C4D;color:#fff;font:inherit;font-size:15px;font-weight:bold;cursor:pointer}button:hover{background:#1c5a40}button:disabled{opacity:.5;cursor:not-allowed}.btns{display:flex;gap:10px}.btns button{flex:1}button.sec{background:#fff;color:#236C4D;border:1px solid #236C4D}button.sec:hover{background:#eef6f0}.ok{color:#236C4D}
.err{color:#b00020;font-size:13px;margin-top:12px;min-height:1em}.foot{margin-top:18px;font-size:12px;color:#4C6658;line-height:1.6;border-top:1px solid #e3ece5;padding-top:12px}
.show{display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12.5px;color:#4C6658}.show input{width:auto;margin:0}
</style></head><body>
<form class="card" id="f" autocomplete="on" novalidate>
<div class="brand"><div class="logo"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></div><div><b>履歷篩選系統</b><small>Recruiting Console・本機</small></div></div>
<h1 id="t">登入</h1><p class="sub" id="s">請輸入帳號與密碼。</p>
<label for="u">帳號</label><input id="u" name="username" autocomplete="username" required>
<label for="p">密碼</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<label class="show"><input type="checkbox" id="sh"> 顯示密碼</label>
<div class="btns"><button id="go" type="submit">登入</button><button id="mk" type="button" class="sec">建立帳號</button></div>
<div class="err" id="e" role="alert"></div>
<div class="foot" id="ft">忘記密碼：關閉系統後刪除專案資料夾裡的 config\\auth.json，再重新開啟系統，就能重新建立帳號（履歷資料不受影響）。</div>
</form>
<script>
(function(){
  var $=function(i){return document.getElementById(i)};var hasAcct=true;
  // 登入、建立帳號是兩個按鈕（2026-12-16 依使用者要求）：建立帳號只建立、不自動登入；已有帳號時「建立帳號」停用
  function mode(has){hasAcct=has;$('t').textContent=has?'登入':'建立帳號';
    $('s').textContent=has?'請輸入帳號與密碼。':'第一次使用：請輸入要用的帳號與密碼（密碼至少 8 個字），按「建立帳號」，再按「登入」。';
    $('mk').disabled=has;$('mk').title=has?'已經建立過帳號（只能有一組帳號）':'';$('go').disabled=!has;
    $('p').autocomplete=has?'current-password':'new-password';$('ft').hidden=!has;($('u').value?$('p'):$('u')).focus()}
  fetch('/api/auth-state',{cache:'no-store'}).then(function(r){return r.json()}).then(function(j){if(j.loggedIn){location.replace('/');return}mode(!j.setup)}).catch(function(){mode(true)});
  $('sh').onchange=function(){$('p').type=$('sh').checked?'text':'password'};
  function send(path,ok){var e=$('e');e.className='err';e.textContent='';
    var body={user:$('u').value,password:$('p').value};
    if(!body.user.trim()||!body.password){e.textContent='請輸入帳號與密碼';return}
    $('go').disabled=$('mk').disabled=true;
    fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Requested-By':'recruit-ui'},body:JSON.stringify(body)})
      .then(function(r){return r.json()}).then(function(j){if(j.ok){ok();return}mode(hasAcct);e.textContent=j.error||'失敗';$('p').select()})
      .catch(function(){mode(hasAcct);e.textContent='連不上系統，請確認系統（黑色視窗）還開著'})}
  $('f').onsubmit=function(ev){ev.preventDefault();if(!hasAcct){$('e').textContent='還沒有帳號，請先按「建立帳號」';return}
    send('/api/login',function(){location.replace('/'+(location.hash||''))})};
  $('mk').onclick=function(){send('/api/auth-setup',function(){mode(true);$('e').className='err ok';$('e').textContent='帳號已建立，請按「登入」';$('go').focus()})};
})();
</script></body></html>`;
