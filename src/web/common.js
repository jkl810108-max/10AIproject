// 網頁共用框架（2026-12-07 從 server.ts 的 PAGE 拆出）：分頁切換、彈出視窗、表格與篩選共用工具、職缺名稱、系統更新提示、跨分頁更新。
// 一般 <script>（非模組）：這裡的頂層函式（showPage、popOn、tipBtn、warnBtn、cellPop、copyText…）其他分頁程式直接用 window.xxx 呼叫。
// 各分頁程式（resumes.js、mails.js、judge.js…）載入完之後，頁面最後呼叫 startApp() 開啟第一個分頁。
window.matchResume=(d,f)=>{if(f.ch&&!d.channels.includes(f.ch))return false;
const yr=parseFloat(f.yr);if(yr>0){const ok=d.fulltimeMonths>=yr*12||(f.yu&&(d.fulltimeUnknown>0||d.fulltimeFreeText)&&d.fulltimeMonths<yr*12);if(!ok)return false}
if(f.cs==='has'&&!d.certs.trim())return false;if(f.cs==='none'&&d.certs.trim())return false;
const ck=(f.ck||'').trim().toLowerCase();if(ck&&!d.certs.toLowerCase().includes(ck))return false;
const lk=(f.lk||'').trim().toLowerCase();if(lk&&!d.languages.toLowerCase().includes(lk))return false;
if(f.st&&d.salaryType!==f.st)return false;
if(f.st==='月薪'||f.st==='時薪'){const lo=parseFloat(f.lo),hi=parseFloat(f.hi);if(lo>=0&&!(d.salaryAmount>=lo))return false;if(hi>=0&&!(d.salaryAmount<=hi))return false}
const q=(f.q||'').trim();if(q){if(!f.qKeys||!d.jobs.some(j=>f.qKeys.has(j.candidateKey)))return false}
return true};
window.quickKeys=async(q)=>{q=(q||'').trim();if(!q)return null;const j=await (await fetch('/api/quick-search?q='+encodeURIComponent(q))).json();return new Set(j.keys||[])};
// 表格一次顯示約 5 列，其餘用表格內捲軸（2026-12-08 依使用者要求，所有清單表格共用；2026-12-11 由 8 列改 5 列）：.wrap 加 fit8（類別名稱沿用）；表格大小一變（重畫、切換分頁、視窗縮放）就依實際前 FIT_ROWS 列的高度重算
const FIT_ROWS=5;window.fitWrap=(w)=>{if(!w||w.offsetParent===null)return;const t=w.querySelector('table');if(!t)return;let h=t.tHead?t.tHead.offsetHeight:0;[...((t.tBodies[0]||{}).rows||[])].slice(0,FIT_ROWS).forEach(r=>{h+=r.offsetHeight});w.style.maxHeight=(h+2)+'px'};
const fitRO=new ResizeObserver(es=>{for(const e of es)window.fitWrap(e.target.closest('.wrap'))});
window.fit8=(w)=>{w.classList.add('fit8');const t=w.querySelector('table');if(t)fitRO.observe(t);return w};
document.querySelectorAll('.wrap.fit8').forEach(w=>window.fit8(w));document.addEventListener('toggle',e=>{if(e.target.open)e.target.querySelectorAll('.wrap.fit8').forEach(window.fitWrap)},true);
// 短暫提示（右下角，約 3 秒消失）：用在操作位置離頁面上方訊息很遠時（F3，2026-12-08）
window.toast=(t,ok)=>{let b=document.getElementById('toast');if(!b){b=el('div',{id:'toast',className:'toast'});document.body.append(b)}b.textContent=t;b.className='toast '+(ok?'ok':'err');b.hidden=false;clearTimeout(window.toast._t);window.toast._t=setTimeout(()=>{b.hidden=true},3000)};
// 2026-12-09 驗收第 6 項：「正職年資至少」只接受 0 以上的數字；輸錯時在欄位旁提示（紅框＋說明），這個條件先不套用。履歷資料庫、履歷覆核、進階搜尋共用
window.checkYears=(inp)=>{const v=inp.value.trim();const bad=(v!==''&&!(Number.isFinite(+v)&&+v>=0))||(v===''&&!!(inp.validity&&inp.validity.badInput));const lab=inp.closest('label')||inp;let m=lab.nextElementSibling&&lab.nextElementSibling.classList.contains('yrerr')?lab.nextElementSibling:null;if(bad){if(!m){m=el('span',{className:'err yrerr',style:'font-size:13px;margin-left:4px'});lab.after(m)}m.textContent='正職年資請填 0 以上的數字（這個條件先不套用）';inp.style.borderColor='#b00020';inp.setAttribute('aria-invalid','true')}else{if(m)m.remove();inp.style.borderColor='';inp.removeAttribute('aria-invalid')}return bad?'':v};
window.fxTable=(widths,...kids)=>{const t=document.createElement('table');t.className='fx';const g=document.createElement('colgroup');for(const w of widths){const c=document.createElement('col');c.style.width=w+'%';g.append(c)}t.append(g,...kids);return t};
const $=(s)=>document.querySelector(s);let data=[];
const el=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p))e[a]=v;e.append(...k);return e};
// 提醒彈出視窗：點 ⚠／🛡 顯示內容，再點一次（或點別處、捲動、按 Esc）關閉
let popAt=null;const popEl=el('div',{className:'pop',hidden:true,onclick:(e)=>e.stopPropagation()});document.body.append(popEl);
function closePop(){popEl.hidden=true;if(popAt)popAt.classList.remove('on');popAt=null}
function warnBtn(d,short){const n=d.warnings.length,a=d.warnAction||0,i=n-a;if(!n)return '';const lines=d.warnings.map((w,k)=>(k<a?'【需要處理】':'【僅供參考】')+w);const head='提醒：需要處理 '+a+' 項、僅供參考 '+i+' 項';return a?tipBtn(short?'⚠':'⚠ '+a+' 項','wact',head,lines):tipBtn(short?'ⓘ':'ⓘ '+i+' 項','winfo',head,lines)}
// 詳細資料一律用彈出視窗顯示（不在表格裡展開，表格不會變形）；wide＝較寬的視窗（逐條理由、原信、草稿）
function popOpen(b,nodes,wide){closePop();const host=b.closest('dialog[open]')||document.body;if(popEl.parentNode!==host)host.append(popEl);popAt=b;b.classList.add('on');popEl.classList.toggle('wide',!!wide);popEl.scrollTop=0;popEl.replaceChildren(...nodes);popEl.hidden=false;const r=b.getBoundingClientRect(),w=popEl.offsetWidth,h=popEl.offsetHeight;let x=Math.max(8,Math.min(r.right-w,window.innerWidth-w-8));let y=r.bottom+6;if(y+h>window.innerHeight-8)y=Math.max(8,r.top-h-6);popEl.style.left=x+'px';popEl.style.top=y+'px'}
function popOn(b,build,wide){if(!b.title)b.title='點一下看內容，再點一下關閉';if(b.tagName!=='BUTTON')b.tabIndex=0;b.onclick=async(e)=>{e.stopPropagation();if(popAt===b){closePop();return}const n=await build();if(n)popOpen(b,n,wide)};b.onkeydown=(e)=>{if(b.tagName!=='BUTTON'&&(e.key==='Enter'||e.key===' ')){e.preventDefault();b.click()}};return b}
function tipBtn(txt,cls,head,lines){return popOn(el('span',{className:cls+' tipbtn',textContent:txt}),()=>[el('b',{textContent:head}),el('ul',{},...lines.map(x=>el('li',{textContent:x})))])}
document.addEventListener('click',closePop);window.addEventListener('scroll',(e)=>{if(e.target instanceof Node&&popEl.contains(e.target))return;closePop()},true);document.addEventListener('keydown',(e)=>{if(e.key==='Escape')closePop()});
// 履歷覆核已整合進 judge.js（p4）；其他地方呼叫 load() 時重載該頁
async function load(){if(window.reloadJudge)await window.reloadJudge()}
async function copyText(t){try{await navigator.clipboard.writeText(t);return true}catch{return false}}
function more(preview,lines){return cellPop(preview,preview,lines)}
// 表格儲存格：顯示摘要，點一下跳出視窗看完整內容，再點一下關閉（與「提醒」相同）
function splitList(s){const a=String(s).split(/[、，,；;\n]+/).map(x=>x.trim()).filter(Boolean);return a.length?a:[String(s)]}
function cellPop(preview,head,lines,wrap){const b=tipBtn('','cellpop',head,lines);b.title='點一下看完整內容，再點一下關閉';b.replaceChildren(wrap?el('span',{className:'pvw',textContent:preview}):el('span',{className:'pv',textContent:'▸ '+preview}));return b}
const none=()=>el('span',{className:'dim',textContent:'—'});
window.jobNames={};window.jobName=(c)=>c?(window.jobNames[c]||c):'未對應職缺';window.loadJobNames=async()=>{try{const m=await (await fetch('/api/search-presets')).json();window.jobNames={};(m.jobs||[]).forEach(j=>{window.jobNames[j.code]=j.title})}catch(e){}};window.loadJobNames();
// 規則設定的目前值（理由是否必填、主管名單欄位等畫面要用）；改了選項後重載
window.POL={};window.loadPolicyValues=async()=>{try{window.POL=(await (await fetch('/api/policy')).json()).values||{}}catch(e){}};window.loadPolicyValues();
// 系統重開提示：每 5 秒比對啟動代號，不同時在右下角顯示「重新整理」提示（不自動重載，避免打斷操作）
let bootId=null;const bootTip=el('div',{className:'boottip',hidden:true},el('span',{textContent:'系統已更新。'}),el('button',{className:'primary',textContent:'重新整理',onclick:()=>location.reload()}),el('button',{textContent:'稍後',onclick:()=>{bootTip.hidden=true}}));document.body.append(bootTip);
setInterval(async()=>{try{const j=await (await fetch('/api/boot',{cache:'no-store'})).json();if(bootId===null)bootId=j.boot;else if(j.boot!==bootId){bootId=j.boot;bootTip.hidden=false}}catch(e){}},5000);fetch('/api/boot').then(r=>r.json()).then(j=>{if(bootId===null)bootId=j.boot}).catch(()=>{});
// 跨分頁更新：改評分條件、履歷修正、轉成履歷、刪除或還原資料後呼叫
window.refreshAfterRules=async()=>{await window.loadJobNames();await window.loadPolicyValues();if(window.refreshStatus)await window.refreshStatus();await load();if(window.loadResumes)await window.loadResumes();if(window.loadMails)await window.loadMails();if(window.markSearchStale)window.markSearchStale();if(window.refreshBadges)window.refreshBadges()};
const H={'X-Requested-By':'recruit-ui'};
function logIt(r,sel){const l=$(sel||'#log');l.className='log '+(r.ok?'ok':'err');l.textContent=(r.ok?'成功：':'未完成：')+r.message+(r.errors&&r.errors.length?'\n- '+r.errors.join('\n- '):'')}
async function busy(on){document.querySelectorAll('button').forEach(b=>b.disabled=on)}
const ALIAS={p7:'p1',p6:'p3',p2:'p4',p11:'p3',p12:'p3',p3u:'p3',p18:'p20'},SUBS={p1:['p7'],p3:['p6','p11','p12']};
// 郵件匣上方的切換按鈕（2026-12-14 依使用者要求）：匯入資料／無法判別／人工履歷／履歷修正／垃圾桶，一次顯示一塊
const MAILTAB={p6:'fix',p11:'conv',p12:'trash',p3u:'unk'};let mailShown='imp';
window.showMail=(name)=>{mailShown=name;for(const b of document.querySelectorAll('#mailsw button')){const on=b.dataset.mail===name;b.classList.toggle('primary',on);b.setAttribute('aria-pressed',String(on));if(on&&!$('#p3').hidden)$('#crumb').textContent='郵件匣 / '+b.firstChild.textContent}for(const x of document.querySelectorAll('.mailpane'))x.hidden=x.dataset.mail!==name};
document.querySelectorAll('#mailsw button').forEach(b=>b.onclick=()=>window.showMail(b.dataset.mail));
const RVTAB={p14:'面試',p15:'備取',p16:'不適合',p21:'已回覆'}; // 履歷覆核的子分頁
function showPage(id){if(id==='p6'){const f=document.getElementById('tab-fold-dup');if(f)f.click()}const mt=MAILTAB[id];const sec=id==='p7'?id:null;if(ALIAS[id])id=ALIAS[id];document.querySelectorAll('.page').forEach(x=>x.hidden=x.id!==id);document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('on',t.dataset.p===(RVTAB[id]?'p4':id)));const ct=document.querySelector('.tab[data-p="'+id+'"]');if(ct)$('#crumb').textContent=ct.firstChild.textContent;else if(id==='p19')$('#crumb').textContent='首頁';if(RVTAB[id])$('#crumb').textContent='履歷覆核 / '+RVTAB[id];history.replaceState(null,'','#'+id);if(id==='p3')window.showMail(mt||mailShown);const H2=window.pageHooks||{};const ps=[id,...(SUBS[id]||[])].map(x=>H2[x]?Promise.resolve(H2[x]()).catch(()=>{}):null);if(sec)Promise.all(ps).then(()=>{const s=document.getElementById(sec);if(s.tagName==='DETAILS')s.open=true;s.scrollIntoView({block:'start'})})}
document.querySelectorAll('.tab').forEach(t=>t.onclick=()=>showPage(t.dataset.p));
// 首頁（p19，2026-12-14 依使用者要求）：由左上角標誌進入；教學步驟點一下只跳出說明，不換頁
document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>showPage(b.dataset.go));
document.querySelectorAll('[data-help]').forEach(b=>popOn(b,()=>[el('b',{textContent:b.textContent}),el('ul',{},...b.dataset.help.split('|').map(t=>el('li',{textContent:t})))]));
// 開啟網址指定的分頁（#p1～#p19，沒有指定＝首頁），並載入郵件匣與匯入狀態（左側選單的郵件匣徽章也靠這個）
async function notifyOnce(){if(sessionStorage.getItem('notified'))return;try{const n=await (await fetch('/api/notify')).json();const parts=[];if(n.unknown)parts.push('有 '+n.unknown+' 封無法判別郵件');if(n.renewal&&n.renewal.length)parts.push('職缺到期提醒：'+n.renewal.join('；'));if(!parts.length)return;sessionStorage.setItem('notified','1');const tip=el('div',{className:'boottip',style:'left:16px;right:auto;max-width:560px'},el('span',{textContent:parts.join('。')}),el('button',{className:'primary',textContent:'到郵件匣',onclick:()=>{tip.remove();showPage('p3u')}}),el('button',{textContent:'知道了',onclick:()=>tip.remove()}));document.body.append(tip)}catch(e){}}
// AI 輔助（2026-12-14）：系統頁開啟後才顯示 AI 按鈕（body.ai-on）；各功能可個別關閉（body.ai-off-功能）。
// aiBtn() 建立按鈕（預設隱藏，不影響原本的畫面）；aiCall() 呼叫 POST /api/ai/功能，失敗（含「AI 尚未串接」）用 toast 告知。AI 只給建議，要人確認才使用。
window.AI={enabled:false,connected:false,features:{},tasks:[]};
window.loadAiStatus=async()=>{try{const j=await (await fetch('/api/ai')).json();window.AI=j;document.body.classList.toggle('ai-on',!!j.enabled);for(const t of j.tasks||[])document.body.classList.toggle('ai-off-'+t.id,!j.features[t.id]);markAiTabs(j);markAiSubs()}catch(e){}};
// 左側選單：頁面裡（含子分頁）有開啟中的 AI 功能，名稱後面加 ✦
const AITABS={p3:['resume-fields','ocr','mail-class'],p4:['evidence','summary','mail-polish','talent-similar'],p1:['employment-type','search-query','ocr'],p8:['rules-draft','synonyms'],p13:['template-draft']};
// 底線子分頁：按鈕有 data-ai="功能,功能"（由 judge.js／rules.js／server.ts 設定），該頁籤裡有開啟中的 AI 功能就加 ✦；
// 子分頁會重畫、文字會被改掉，所以用 MutationObserver 補上（已有 ✦ 就不動，不會無限觸發）
function markAiSubs(){const j=window.AI||{};for(const b of document.querySelectorAll('.subtabs button')){const ai=b['data-ai']||b.dataset.ai;if(!ai)continue;const on=!!j.enabled&&ai.split(',').some(t=>j.features&&j.features[t]!==false);const m=b.querySelector('.aimark');if(on&&!m)b.append(el('span',{className:'aimark',textContent:'✦',title:'這個分頁有 AI 功能'}));else if(!on&&m)m.remove()}}
let aiSubQ=0;new MutationObserver(()=>{if(aiSubQ)return;aiSubQ=requestAnimationFrame(()=>{aiSubQ=0;markAiSubs()})}).observe(document.body||document.documentElement,{childList:true,subtree:true,characterData:true});
function markAiTabs(j){for(const b of document.querySelectorAll('.tab')){const on=!!j.enabled&&(AITABS[b.dataset.p]||[]).some(t=>j.features[t]!==false);const m=b.querySelector('.aimark');if(on&&!m)b.insertBefore(el('span',{className:'aimark',textContent:'✦',title:'這一頁有 AI 功能'}),b.firstChild.nextSibling);else if(!on&&m)m.remove()}}
window.aiBtn=(task,label,run)=>{const b=el('button',{type:'button',className:'aibtn aibtn-'+task,textContent:'✦ '+label,title:'AI 建議（僅供參考，要您確認後才會使用）'});b.onclick=async(e)=>{e.preventDefault();e.stopPropagation();await run(b)};return b};
window.aiCall=async(task,body,btn)=>{const t=btn?btn.textContent:'';if(btn){btn.disabled=true;btn.textContent='AI 處理中…'}try{const r=await fetch('/api/ai/'+task,{method:'POST',headers:{'X-Requested-By':'recruit-ui','Content-Type':'application/json'},body:JSON.stringify(body||{})});const j=await r.json();if(!j.ok)window.toast(j.error||'AI 呼叫失敗');return j}catch(e){window.toast('AI 呼叫失敗');return {ok:false,error:'AI 呼叫失敗'}}finally{if(btn){btn.disabled=false;btn.textContent=t}}};
window.aiNote=(t)=>el('div',{className:'ainote',textContent:'✦ '+(t||'AI 建議（僅供參考，請確認後再使用）')});
// 看原信（郵件匣與履歷資料庫共用）：只顯示文字、敏感欄位已由伺服器遮蔽
window.mailViewer=(sha,label)=>{const b=el('button',{type:'button',textContent:label||'看原信',title:'點一下在彈出視窗看信件內容，再點一下關閉'});const NL=String.fromCharCode(10);return popOn(b,async()=>{const j=await (await fetch('/api/mail-content?sha='+sha)).json();const pre=(ls)=>el('pre',{className:'mailtext',textContent:ls.join(NL)});const box=!j.ok?el('div',{className:'msg err',textContent:j.error}):el('div',{},el('div',{className:'mailhead'},...[['寄件者',j.from],['收件者',j.to],['日期',(j.date||'').slice(0,16).replace('T',' ')],['主旨',j.subject],['檔案',j.file]].map(([k,v])=>el('div',{},el('b',{textContent:k+'：'}),v||'（無）'))),pre(j.body.length?j.body:['（信件沒有內文）']),...j.attachments.map(a=>el('details',{},el('summary',{textContent:'附件：'+a.name+'（'+a.kind+'，'+Math.max(1,Math.round(a.size/1024))+' KB）'+(a.status==='ok'?'':'— '+a.message)}),a.text.length?pre(a.text):el('div',{className:'dim',textContent:'沒有可顯示的文字'}),a.status==='ok'?'':window.aiBtn('ocr','AI 讀出文字',async(bt)=>{const x=await window.aiCall('ocr',{sha:sha,name:a.name},bt);if(x.ok)bt.after(el('div',{className:'aibox'},window.aiNote('AI 讀出的文字（僅供參考；要轉成履歷請按「轉成履歷」並自行確認欄位）'),pre(x.result.text.split(NL))))}))));return [box]},true)};
// 登入（2026-12-16）：任何 API 回 401（閒置太久、系統重開）就轉到登入畫面；左側選單下方顯示帳號與「登出」
(function(){const of=window.fetch.bind(window);window.fetch=async(...a)=>{const r=await of(...a);if(r.status===401){try{const j=await r.clone().json();if(j&&j.login){location.href='/login'+location.hash}}catch{}}return r}})();
window.initAuthBar=initAuthBar;async function initAuthBar(){const box=document.getElementById('authbar');if(!box)return;let j={};try{j=await (await fetch('/api/auth-state')).json()}catch{}
if(!j.user){box.hidden=true;return}box.hidden=false;box.replaceChildren(el('span',{className:'who',title:'目前登入的帳號',textContent:'👤 '+j.user}),
el('button',{type:'button',className:'logout',textContent:'登出',onclick:async()=>{if(!await ask('確定要登出嗎？'))return;try{await fetch('/api/logout',{method:'POST',headers:{'X-Requested-By':'recruit-ui'}})}catch{}location.href='/login'}}))}
function startApp(){initAuthBar();notifyOnce();window.loadAiStatus();showPage(/^#p([1-9]|1[0-9]|2[01])$/.test(location.hash)?location.hash.slice(1):'p19');if(window.loadMails)window.loadMails();if(window.refreshStatus)window.refreshStatus()}

// 釘選上方選單（2026-12-10）：選單在上方時可固定在頂端；記在這個瀏覽器（localStorage），下次打開沿用
(function(){const b=document.getElementById('pinbtn');if(!b)return;const set=(on)=>{document.body.classList.toggle('pinned',on);b.setAttribute('aria-pressed',String(on));b.textContent=on?'📌 取消釘選':'📌 釘選選單';try{localStorage.setItem('pinTop',on?'1':'0')}catch(e){}};let on=false;try{on=localStorage.getItem('pinTop')==='1'}catch(e){}set(on);b.onclick=(e)=>{e.stopPropagation();set(!document.body.classList.contains('pinned'))}})();

// 頁內對話框：取代瀏覽器內建的 confirm()／prompt()／alert()（桌面版內建瀏覽器面板會直接略過這些視窗，按鈕就像按不動；2026-12-15）
// ask(訊息)＝確定／取消，回傳 true／false；askText(訊息, 預設值)＝回傳輸入的文字，取消回傳 null；alert 改成頁面上方的提示
(function(){
  let css=false;
  function initCss(){
    if(css)return;css=true;document.head.append(el('style',{textContent:'dialog.ask{border:1px solid var(--line,#cbded2);border-radius:10px;padding:16px 18px;max-width:520px;width:calc(100% - 40px);background:var(--paper,#fbfdf9)}dialog.ask::backdrop{background:rgba(23,60,47,.35)}dialog.ask .amsg{white-space:pre-wrap;line-height:1.6;margin:0 0 12px}dialog.ask textarea{width:100%;box-sizing:border-box;font:inherit;min-height:70px}dialog.ask .row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}'}))
  }
  function dialog(msg,withInput,def){
    initCss();
    return new Promise((res)=>{
      const dlg=el('dialog',{className:'ask'});
      const ta=withInput?el('textarea',{value:def||''}):null;
      let done=false;
      const end=(v)=>{if(done)return;done=true;dlg.close();dlg.remove();res(v)};
      const ok=el('button',{type:'button',className:'primary',textContent:'確定',onclick:()=>end(withInput?ta.value:true)});
      dlg.append(el('div',{className:'amsg',textContent:String(msg)}),...(ta?[ta]:[]),el('div',{className:'row'},el('button',{type:'button',textContent:'取消',onclick:()=>end(withInput?null:false)}),ok));
      dlg.addEventListener('cancel',(e)=>{e.preventDefault();end(withInput?null:false)});
      document.body.append(dlg);dlg.showModal();(ta||ok).focus();
    });
  }
  // 只顯示訊息、只有「關閉」的視窗（AI 判斷結果等）
  window.tell=(msg,title)=>{initCss();const dlg=el('dialog',{className:'ask'});const end=()=>{dlg.close();dlg.remove()};dlg.append(...(title?[el('b',{textContent:title})]:[]),el('div',{className:'amsg',style:'white-space:pre-wrap;margin:8px 0',textContent:String(msg)}),el('div',{className:'row'},el('button',{type:'button',className:'primary',textContent:'關閉',onclick:end})));dlg.addEventListener('cancel',(e)=>{e.preventDefault();end()});document.body.append(dlg);dlg.showModal()};
  window.ask=(msg)=>dialog(msg,false);
  window.askText=(msg,def)=>dialog(msg,true,def);
  window.alert=(m)=>window.toast(String(m),false);
})();
