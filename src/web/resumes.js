// 「履歷資料庫」分頁（p1，原名履歷資料庫）。2026-12-07 從 server.ts 的 PAGE 拆出。
// 2026-12-11 依使用者要求：原本的搜尋框與「進階搜尋」（search.js，已刪）合併成一個多行關鍵字框，結果就在這張表：多一欄「命中」，點開看命中的欄位與原文。
// 關鍵字一律走 /api/search（searchPeople，以人為單位、不計分、不淘汰；withName＝也比對姓名），其餘篩選照舊在前端用 window.matchResume。
// 同一人跨職缺、跨管道合併成一列；篩選條件與履歷覆核共用 window.matchResume；一次顯示約 8 筆，其餘用表格內捲軸。
(function () {
let rdata=[],rtok=0;
// 候選人工作台（2026-12-09 依使用者要求）：上方統計、點一列在右側（窄螢幕在清單下方）看履歷摘要、必要條件證據與覆核狀態。
// 資料一律沿用既有 API：/api/dashboard（統計，與儀表板同一算法）、/api/judgements（判定與證據）、/api/candidates（覆核狀態）；這裡只顯示，覆核仍在「履歷覆核」分頁做
let selKey='',side={jr:new Map(),cand:new Map(),kpi:null,pending:0};
// 正職年資：表格只顯示括弧前的主要內容（例：「3年3個月」「不明」「待確認」），括弧內的說明點一下才在彈出視窗顯示，列才不會被撐高（2026-12-08 依使用者要求）
function ftCell(ft,lines){const i=ft.indexOf('（');const main=i>0?ft.slice(0,i):ft;const extra=i>0?ft.slice(i+1).replace(/）$/,''):'';
const b=cellPop(main,'正職年資：'+ft,extra?['說明：'+extra,...lines]:lines,true);if(extra)b.append(el('span',{className:'dim',textContent:' ⓘ',title:extra}));return b}
async function loadResumes(){const [j]=await Promise.all([fetch('/api/resumes').then(r=>r.json()),loadSide()]);rdata=Array.isArray(j)?j:[];const sel=$('#rjob');const cur=sel.value;sel.replaceChildren(new Option('全部',''));
// 職缺選單＝全部職缺（含還沒有人應徵的新職缺，2026-12-08 修正：原本只列有應徵者的職缺，新增職缺不會出現）＋履歷裡出現、已不在職缺清單的
if(!Object.keys(window.jobNames||{}).length&&window.loadJobNames)await window.loadJobNames();
const jm=new Map(Object.entries(window.jobNames||{}));rdata.forEach(d=>d.jobs.forEach(j=>{if(!jm.has(j.code))jm.set(j.code,j.title)}));
[...jm].sort((a,b)=>a[0]<b[0]?-1:1).forEach(([c,t])=>sel.add(new Option(t,c)));sel.value=[...sel.options].some(o=>o.value===cur)?cur:'';const cc=$('#rch'),cv=cc.value;cc.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.channels))].sort().forEach(x=>cc.add(new Option(x,x)));cc.value=cv;
const ct=$('#rcounty'),ctv=ct.value,cl=[...new Set(rdata.flatMap(d=>d.counties||[]))].sort((a,b)=>/未填|無法/.test(a)?1:/未填|無法/.test(b)?-1:a.localeCompare(b,'zh-Hant'));ct.replaceChildren(new Option('全部',''),...cl.map(x=>new Option(x,x)));ct.value=cl.includes(ctv)?ctv:'';
if($('#rq').value.trim())await runKw(true);else renderResumes()}
// ---- 欄位設定與排序（2026-12-10 依使用者要求）：可選要顯示的欄位、調整順序、點欄位標題排序，並存成「常用檢視」 ----
// 預設＝原本的 14 欄與順序（不排序＝原本的順序）；設定存在資料庫的 table_views（/api/views），換連接埠也不會不見。
const salaryKey=(d)=>d.salaryAmount==null?null:d.salaryAmount;
const COLS=[
{id:'job',label:'職缺',w:8,sort:d=>d.jobs.map(j=>j.title).join('、'),cell:(d)=>el('td',{className:'jobs',textContent:d.jobs.map(j=>j.title).join('\n')})},
{id:'name',label:'姓名',w:5.5,sort:d=>d.name,cell:(d)=>{const c=el('td',{},d.name);if(d.sameNameHints.length)c.append(el('div',{className:'warn'},more('👥 同名不同人',d.sameNameHints)));return c}},
{id:'contact',label:'聯絡資料',w:16,sort:d=>d.phone||d.email,cell:(d)=>el('td',{style:'overflow-wrap:anywhere'},el('div',{textContent:d.phone+(d.residence?' · '+d.residence:''),title:d.phone+(d.residence?' · '+d.residence:'')}),el('div',{className:'sub',textContent:d.email}),d.commute?el('div',{className:'sub',textContent:'通勤：'+d.commute,title:'應徵者自填的通勤時間（只顯示，不影響判定）：'+d.commute}):'')},
{id:'ship',label:'投遞',w:8.5,sort:d=>d.firstReceivedAt,cell:(d)=>el('td',{},cellPop(d.firstReceivedAt.slice(5,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+'次':''),'投遞紀錄（'+d.submissions+' 次）',d.submissionDetails.map(x=>x.receivedAt.slice(0,16).replace('T',' ')+'｜'+x.channel+'｜'+x.jobTitle+(x.forwardedBy?'｜'+x.forwardedBy:'')+(x.receivedAtSource&&x.receivedAtSource!=='mail'?'｜時間來源：'+x.receivedAtSource:''))))},
{id:'edu',label:'學歷',w:6,sort:d=>d.education[0]||'',cell:(d)=>el('td',{},d.education.length?cellPop(d.education[0]+(d.education.length>1?' 等'+d.education.length+'項':''),'學歷',d.education):none())},
{id:'ft',label:'正職年資',w:6.5,sort:d=>d.fulltimeMonths,cell:(d,x)=>el('td',{},ftCell(d.fulltime||'—',x.ftLines))},
{id:'skills',label:'技能',w:5.5,sort:d=>d.skills,cell:(d)=>el('td',{},d.skills?cellPop(d.skills,'技能',splitList(d.skills)):none())},
{id:'certs',label:'證照',w:5,sort:d=>d.certs,cell:(d)=>el('td',{},d.certs?cellPop(d.certs,'證照',splitList(d.certs)):none())},
{id:'lang',label:'語言',w:5,sort:d=>d.languages,cell:(d)=>el('td',{},d.languages?cellPop(d.languages,'語言',splitList(d.languages)):none())},
{id:'salary',label:'期望薪資',w:7,sort:salaryKey,cell:(d)=>el('td',{textContent:d.desiredSalary})},
{id:'avail',label:'可到職日',w:7,sort:d=>d.availableDate,cell:(d)=>el('td',{textContent:d.availableDate})},
{id:'portfolio',label:'作品集',w:5,sort:d=>d.portfolioUrls.length,cell:(d)=>el('td',{},d.portfolioUrls.length?more(d.portfolioUrls[0],d.portfolioUrls):none())},
{id:'exp',label:'工作經歷',w:6.5,sort:d=>d.experiences.length,cell:(d,x)=>el('td',{},x.ex)},
{id:'warn',label:'提醒',w:5.5,sort:d=>d.warnAction*100+d.warnings.length,cell:(d)=>el('td',{},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):'')},
// 以下預設不顯示，可在「欄位與檢視」勾選
{id:'residence',label:'居住地',w:7,sort:d=>d.residence,cell:(d)=>el('td',{textContent:d.residence||'—'})},
{id:'commute',label:'通勤',w:6,sort:d=>d.commute,cell:(d)=>el('td',{textContent:d.commute||'—',title:'應徵者自填（只顯示，不影響判定）'})},
{id:'screening',label:'可排班時段',w:9,sort:d=>d.screeningAnswer,cell:(d)=>el('td',{},d.screeningAnswer?cellPop(d.screeningAnswer,'可排班時段（篩選題答案）',[d.screeningAnswer]):none())},
{id:'dloc',label:'希望地點',w:7,sort:d=>d.desiredLocation,cell:(d)=>el('td',{textContent:d.desiredLocation||'—'})},
{id:'status',label:'就業狀態',w:6,sort:d=>d.employmentStatus,cell:(d)=>el('td',{textContent:d.employmentStatus||'—'})},
];
// 「命中」欄：只在有關鍵字時出現（放在姓名後面），不算在 14 個預設欄位裡，也不進「欄位與檢視」
const hitOf=(d)=>kw?d.jobs.map(j=>kw.map.get(j.candidateKey)).find(Boolean)||null:null;
function hitCell(c){const box=el('div',{style:'margin-bottom:6px'},el('b',{textContent:(c.matched?'✔ ':'✘ ')+c.alts.join(' 或 '),style:'color:'+(c.matched?'#1b7a2b':'#b00020')}));
for(const h of c.hits){const x=el('div',{className:'ev'});x.innerHTML='<small class="dim">'+h.field.replace(/[<>&]/g,'')+'（'+h.kw.join('、').replace(/[<>&]/g,'')+'）</small> '+h.snippet;box.append(x)} // snippet 在伺服器端已跳脫，只含 <mark>
if(c.matched&&!c.hits.length)box.append(el('div',{className:'dim',textContent:'（命中，原文片段略）'}));return box}
const hitNodes=(r)=>[el('b',{textContent:'關鍵字命中：'+r.matchedCount+' / '+kw.n+' 個條件'}),...r.conditions.map(hitCell)];
const HITCOL={id:'hits',label:'命中',w:5,sort:d=>{const r=hitOf(d);return r?r.matchedCount:null},cell:(d)=>{const r=hitOf(d);if(!r)return el('td',{},none());
const b=popOn(el('span',{className:'poplink hitn '+(r.matchedCount===kw.n?'ok':'part'),textContent:'▸ '+r.matchedCount+'/'+kw.n,title:'點一下看命中的欄位與原文，再點一下關閉'}),()=>hitNodes(r),true);return el('td',{},b)}};
const DEFAULT_COLS=COLS.slice(0,14).map(c=>c.id);
const FIDS=['rjob','rch','rcounty','ryr','ryu','rcs','rcert','rlang','rsal','rsmin','rsmax','rexp','rwarn','rq','rmode','rall'];
// 關鍵字搜尋的結果：kw＝{n:條件數, map:候選人鍵→搜尋列}；沒有關鍵字＝null
let kw=null,kwSeq=0,meta=null;
let tcfg={cols:DEFAULT_COLS.slice(),sort:null};
const colOf=(id)=>id==='hits'?HITCOL:COLS.find(c=>c.id===id);
const shownCols=()=>{const c=tcfg.cols.map(colOf).filter(Boolean);if(kw){const i=c.findIndex(x=>x.id==='name');c.splice(i<0?0:i+1,0,HITCOL)}return c};
function cmpVal(a,b){const na=a===null||a===undefined||a==='',nb=b===null||b===undefined||b==='';if(na||nb)return na&&nb?0:na?1:-1;return typeof a==='number'&&typeof b==='number'?a-b:String(a).localeCompare(String(b),'zh-Hant')}
function renderHead(){const t=$('#rtable');const cols=shownCols();const tot=cols.reduce((n,c)=>n+c.w,0)||1;
t.querySelector('colgroup').replaceChildren(...cols.map(c=>el('col',{style:'width:'+(c.w/tot*100).toFixed(2)+'%'})));
t.querySelector('thead tr').replaceChildren(...cols.map(c=>{const on=tcfg.sort&&tcfg.sort.key===c.id;const th=el('th',{textContent:c.label+(on?(tcfg.sort.dir==='asc'?' ▲':' ▼'):''),title:'點一下依「'+c.label+'」排序，再點一下反向，第三下取消排序',style:'cursor:pointer'});
th.onclick=()=>{const s=tcfg.sort;tcfg.sort=!s||s.key!==c.id?{key:c.id,dir:'asc'}:s.dir==='asc'?{key:c.id,dir:'desc'}:null;renderResumes()};return th}));
const nc=cols.filter(c=>c!==HITCOL).length;$('#rtable').style.minWidth=nc>14?(nc*70)+'px':''}
function renderResumes(){++rtok;const job=$('#rjob').value,cty=$('#rcounty').value,all=$('#rall').checked;const tb=$('#rrows');tb.replaceChildren();let n=0;
const f={ch:$('#rch').value,yr:window.checkYears($('#ryr')),yu:$('#ryu').checked,cs:$('#rcs').value,ck:$('#rcert').value,lk:$('#rlang').value,st:$('#rsal').value,lo:$('#rsmin').value,hi:$('#rsmax').value};
const wf=$('#rwarn').value,xf=$('#rexp').value;
renderHead();const cols=shownCols();
let list=rdata;if(tcfg.sort){const c=colOf(tcfg.sort.key);if(c){const k=tcfg.sort.dir==='desc'?-1:1;list=rdata.map((d,i)=>({d,i,v:c.sort(d)})).sort((a,b)=>{const na=a.v===null||a.v===undefined||a.v==='',nb=b.v===null||b.v===undefined||b.v==='';if(na!==nb)return na?1:-1;return k*cmpVal(a.v,b.v)||a.i-b.i}).map(x=>x.d)}}
for(const d of list){if(job&&!d.jobs.some(j=>j.code===job))continue;if(cty&&!(d.counties||[]).includes(cty))continue;
if(kw){const r=hitOf(d);if(!r||(!r.passes&&!all))continue}
if(wf==='any'&&!d.warnings.length)continue;if(wf==='act'&&!d.warnAction)continue;if(wf==='info'&&(d.warnAction||!d.warnings.length))continue;if(wf==='none'&&d.warnings.length)continue;if(xf==='none'&&d.experiences.length)continue;if(xf==='has'&&!d.experiences.length)continue;
if(!window.matchResume(d,f))continue;n++;
const expLines=d.experiences.map(x=>x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'+(x.duties?'：'+x.duties:''));
const scrLines=d.screeningAnswer?['排班（篩選題「固定可排班的星期與時段區間？」）：'+d.screeningAnswer]:[];
const noteLines=d.otherExperienceNotes.length?['非正職備註：'+d.otherExperienceNotes.join('；')]:[];
const exPrev=d.experiences.length?d.experiences.length+' 段：'+d.experiences[0].company:(d.freeTextExperience?'敘述文字':(d.screeningAnswer?'排班：'+d.screeningAnswer:''));
const exBody=[...(d.experiences.length?expLines:(d.freeTextExperience?[d.freeTextExperience]:[])),...scrLines,...noteLines];
const ex=exPrev?cellPop(exPrev,'工作經歷'+(d.experiences.length?'（'+d.experiences.length+' 段）':''),exBody):none();
if(d.otherExperienceNotes.length)ex.append(el('div',{className:'n',textContent:'有非正職備註'}));
const ftLines=[...d.experiences.map(x=>(x.type==='正職'?'計入':(/待確認/.test(x.type)?'暫計入（正職待確認）':'不計'))+'｜'+x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'),...(d.experiences.length?[]:[d.freeTextExperience?'經歷為敘述文字，無法逐段計算，年資需人工確認':'沒有工作經歷資料']),...noteLines,'規則：只計正職；重疊月份只算一次；在職至今算到基準日。'];
const ctx={ex,ftLines};
const tr=el('tr',{tabIndex:0,ariaSelected:String(d.key===selKey),className:d.key===selKey?'sel':''},...cols.map(c=>c.cell(d,ctx)));
tr.dataset.k=d.key;tr.onclick=(e)=>{if(e.target.closest('button,a,input,select,textarea,.poplink,.tipbtn,.warn,[role=button]'))return;pick(d,tr,true)};tr.onkeydown=(e)=>{if(e.key==='Enter'&&e.target===tr)pick(d,tr,true)};tb.append(tr)}
const curTr=[...tb.querySelectorAll('tr')].find(x=>x.dataset.k===selKey);const cur=curTr&&rdata.find(x=>x.key===selKey);if(!cur){const first=tb.querySelector('tr');const fd=first&&rdata.find(x=>x.key===first.dataset.k);if(fd)pick(fd,first,false);else showDetail(null)}else showDetail(cur);
$('#rcount').textContent='　目前列出 '+n+' / 共 '+rdata.length+' 位（同一人投多個職缺或多個管道已合併為一列）。';fitRows()}
// ---- 關鍵字搜尋（多行條件） ----
const H={'X-Requested-By':'recruit-ui','Content-Type':'application/json'};
let metaP=null;
function loadMeta(){return metaP||(metaP=(async()=>{meta=await (await fetch('/api/search-presets')).json();const box=$('#rscopes');box.replaceChildren(...meta.scopes.map(([k,label])=>el('label',{},el('input',{type:'checkbox',value:k,checked:meta.defaultScopes.includes(k)}),' '+label)))})())}
const scopes=()=>[...$('#rscopes').querySelectorAll('input:checked')].map(i=>i.value);
function say(t,cls){const m=$('#rsmsg');m.textContent=t||'';m.className='msg'+(cls?' '+cls:'')}
// quiet：資料重讀時用原條件重搜，不改訊息
async function runKw(quiet){const q=$('#rq').value;if(!q.trim()){kw=null;renderResumes();return}await loadMeta();const my=++kwSeq;
let res;try{res=await (await fetch('/api/search',{method:'POST',headers:H,body:JSON.stringify({conditions:q,mode:$('#rmode').value,scopes:scopes(),showAll:true,withName:true})})).json()}catch(e){say('搜尋失敗：'+e.message,'err');return}
if(my!==kwSeq)return;if(res.error){say(res.error,'err');return}
const map=new Map();for(const r of res.rows||[])for(const k of (r.keys||[r.key]))map.set(k,r);kw={n:(res.conditions||[]).length,map};if(!kw.n)kw=null;
if(!quiet){const hit=(res.rows||[]).filter(r=>r.passes).length;say(kw?(kw.n+' 個條件（'+($('#rmode').value==='all'?'全部都要命中':'命中任一')+'）：'+hit+' 人符合'):'',kw?'ok':'')}renderResumes()}
async function fillFromJob(){const j=$('#rjob').value;if(!j){say('請先在下方「職缺」選一個職缺','err');$('#rjob').focus();return}
$('#rq').value=(await (await fetch('/api/search-fill?job='+encodeURIComponent(j))).json()).conditions||'';$('#rall').checked=true;$('#rmode').value='all';await runKw(true);say('已帶入「'+window.jobName(j)+'」的必要條件與加分條件，並列出這個職缺的全部應徵者（看每個人命中哪些）','ok')}
// 「評分條件設定」的「到進階搜尋試搜」帶過來
async function openAdvancedSearch(o){o=o||{};await loadMeta();$('#rq').value=(o.q||'').trim();$('#rmode').value='all';if(o.job!==undefined){$('#rjob').value=o.job||''}$('#rall').checked=!!o.job;
$('#rscopes').querySelectorAll('input').forEach(i=>{i.checked=meta.defaultScopes.includes(i.value)});await runKw(true);
say(o.from==='rules'?'已帶入「評分條件設定」這條的關鍵字（列出這個職缺的全部應徵者，看每個人命中哪些）。注意：這裡不套用同義詞表、範圍可自選，結果可能與判定不同；判定以「評分條件設定」的試算為準。':'','ok')}
window.openAdvancedSearch=openAdvancedSearch;
window.refreshSearchJobs=()=>{};window.markSearchStale=()=>{}; // 資料重讀（loadResumes）時已用原條件重搜
// 「欄位與檢視」對話框：勾選欄位、上下移動調整順序；常用檢視（欄位＋排序＋篩選）可套用、另存、刪除
const VH={'X-Requested-By':'recruit-ui','Content-Type':'application/json'};
let views=[];
async function loadViews(){try{views=(await (await fetch('/api/views')).json()).views||[]}catch(e){views=[]}fillViewSel()}
function fillViewSel(){const s=$('#rview');if(!s)return;const v=s.value;s.replaceChildren(new Option('（預設檢視）',''),...views.map(x=>new Option(x.name,x.name)));s.value=views.some(x=>x.name===v)?v:''}
function currentSettings(){const filters={};for(const id of FIDS){const e=$('#'+id);if(!e)continue;const v=e.type==='checkbox'?e.checked:e.value;if(v!==''&&v!==false)filters[id]=v}return{columns:tcfg.cols.slice(),sort:tcfg.sort,filters}}
function applySettings(st){tcfg.cols=(st&&st.columns||DEFAULT_COLS).filter(id=>colOf(id));if(!tcfg.cols.length)tcfg.cols=DEFAULT_COLS.slice();tcfg.sort=st&&st.sort&&colOf(st.sort.key)?st.sort:null;
for(const id of FIDS){const e=$('#'+id);if(!e)continue;const v=st&&st.filters?st.filters[id]:undefined;if(e.type==='checkbox')e.checked=!!v;else e.value=v===undefined?'':String(v);if(e.tagName==='SELECT'&&e.value!==(v===undefined?'':String(v)))e.value=''}salaryUi();if($('#rq').value.trim())runKw();else{kw=null;renderResumes()}}
function openColumns(){const dlg=el('dialog',{className:'xfer'});const close=()=>{dlg.close();dlg.remove()};let order=tcfg.cols.slice();const on=new Set(order);const all=[...order,...COLS.map(c=>c.id).filter(id=>!on.has(id))];
const list=el('div');const draw=()=>{list.replaceChildren(...all.map((id,i)=>{const c=colOf(id);const cb=el('input',{type:'checkbox',checked:on.has(id),onchange:(e)=>{if(e.target.checked)on.add(id);else on.delete(id)}});
const mv=(k)=>{const j=i+k;if(j<0||j>=all.length)return;[all[i],all[j]]=[all[j],all[i]];draw()};
return el('div',{style:'display:flex;align-items:center;gap:6px;padding:2px 0'},el('label',{style:'flex:1;margin:0;color:inherit;display:flex;gap:6px;align-items:center'},cb,c.label+(DEFAULT_COLS.includes(id)?'':'（預設不顯示）')),el('button',{type:'button',textContent:'↑',disabled:i===0,onclick:()=>mv(-1)}),el('button',{type:'button',textContent:'↓',disabled:i===all.length-1,onclick:()=>mv(1)}))}))};draw();
const msg=el('div',{className:'msg'});
const apply=()=>{const cols=all.filter(id=>on.has(id));if(!cols.length){msg.className='msg err';msg.textContent='至少要顯示一個欄位';return false}tcfg.cols=cols;renderResumes();return true};
const name=el('input',{placeholder:'例如：兼職客服先看排班',style:'width:100%;box-sizing:border-box',value:$('#rview').value||''});
const save=async()=>{if(!apply())return;if(!name.value.trim()){msg.className='msg err';msg.textContent='請填檢視名稱';name.focus();return}
if(views.some(v=>v.name===name.value.trim())&&!confirm('已有同名的檢視「'+name.value.trim()+'」，要覆蓋嗎？'))return;
const r=await (await fetch('/api/views',{method:'POST',headers:VH,body:JSON.stringify({name:name.value.trim(),settings:currentSettings()})})).json();if(!r.ok){msg.className='msg err';msg.textContent=r.error;return}
views=r.views;fillViewSel();$('#rview').value=name.value.trim();close();if(window.toast)window.toast('已儲存常用檢視「'+name.value.trim()+'」')};
const del=async()=>{const v=$('#rview').value;if(!v){msg.className='msg err';msg.textContent='目前套用的是預設檢視，沒有可刪除的';return}if(!confirm('刪除常用檢視「'+v+'」？'))return;
const r=await (await fetch('/api/views',{method:'POST',headers:VH,body:JSON.stringify({action:'delete',name:v})})).json();if(!r.ok){msg.className='msg err';msg.textContent=r.error;return}views=r.views;fillViewSel();close()};
dlg.append(el('h3',{textContent:'履歷資料庫：欄位與常用檢視'}),
el('fieldset',{},el('legend',{textContent:'欄位'}),list,el('div',{className:'row'},el('button',{type:'button',className:'primary',textContent:'套用',onclick:()=>{if(apply())close()}}),el('button',{type:'button',textContent:'恢復預設欄位',onclick:()=>{all.splice(0,all.length,...DEFAULT_COLS,...COLS.map(c=>c.id).filter(id=>!DEFAULT_COLS.includes(id)));on.clear();DEFAULT_COLS.forEach(id=>on.add(id));draw()}}))),
el('fieldset',{},el('legend',{textContent:'存成常用檢視'}),el('label',{},'檢視名稱'),name,el('div',{className:'row'},el('button',{type:'button',textContent:'儲存（欄位＋排序＋篩選）',onclick:save}),el('button',{type:'button',className:'clr',textContent:'刪除目前套用的檢視',onclick:del}))),
msg,el('div',{className:'row'},el('button',{type:'button',textContent:'關閉',onclick:close})));
dlg.addEventListener('cancel',(e)=>{e.preventDefault();close()});document.body.append(dlg);dlg.showModal()}
// ---- 候選人工作台：統計與所選候選人（2026-12-09） ----
async function loadSide(){try{const [jg,cs,db]=await Promise.all([fetch('/api/judgements').then(r=>r.json()),fetch('/api/candidates').then(r=>r.json()),fetch('/api/dashboard?scope=all').then(r=>r.json())]);
const jr=new Map();for(const job of (jg.jobs||[]))for(const r of (job.rows||[]))jr.set(r.key,{...r,jobTitle:job.title});
side={jr,cand:new Map((Array.isArray(cs)?cs:[]).map(c=>[c.key,c])),kpi:db&&db.kpi||null,pending:(db&&db.jobs||[]).reduce((s,x)=>s+(x.pending||0),0),apps:Array.isArray(cs)?cs.length:0}}catch(e){side.kpi=null}renderKpis()}
// 數字沿用儀表板（/api/dashboard?scope=all，與週報同一算法）；名稱沿用系統用語：系統判定叫「條件待確認」、人資沒標決定叫「尚未覆核」
function renderKpis(){const box=$('#rkpis');if(!box)return;const k=side.kpi;if(!k){box.replaceChildren();return}
const card=(t,n,s)=>el('div',{className:'rkpi'},el('span',{textContent:t}),el('strong',{textContent:String(n)}),el('small',{textContent:s}));
box.replaceChildren(card('候選人數',k.people,'不重複的人；應徵 '+side.apps+' 筆（人＋職缺）'),card('符合必要條件',k.pass,'各職缺合計（人＋職缺）'),card('條件待確認',side.pending,'系統判定：履歷缺少某條必要條件的證據'),card('尚未覆核（人資）',k.undecided,'人資還沒標決定'))}
const STL={pass:'符合',pending:'條件待確認',fail:'未達'};
const stp=(s)=>el('span',{className:'stp st-'+(STL[s]?s:'none'),textContent:STL[s]||'未評分'});
const htmlLine=(h)=>{const x=el('div',{className:'ev'});x.innerHTML=h;return x}; // 證據在伺服器端已跳脫，只含 <mark>（與 judge.js 相同）
function pick(d,tr,user){selKey=d.key;$('#rrows').querySelectorAll('tr.sel').forEach(x=>{x.classList.remove('sel');x.ariaSelected='false'});if(tr){tr.classList.add('sel');tr.ariaSelected='true'}showDetail(d);
if(user){const box=$('#rdetail');const r=box.getBoundingClientRect();if(r.top>innerHeight-60||r.bottom<0)box.scrollIntoView({block:'start',behavior:'smooth'})}}
// AI 輔助（2026-12-14）：有「工作性質未註明」的經歷時，可請 AI 提示可能的工作性質（只提示；要修改請到「重複與修正」）
function aiExp(d,node){if(!d.experiences.some(x=>/未註明/.test(x.type||'')))return node;const out=el('div');return el('div',{},node,window.aiBtn('employment-type','AI 提示工作性質',async(bt)=>{const x=await window.aiCall('employment-type',{key:d.key},bt);if(!x.ok)return;const it=x.result.items||[];out.replaceChildren(el('div',{className:'aibox'},window.aiNote('AI 提示（只是參考；年資仍照規則算，要改工作性質請到「郵件匣 → 重複與修正」修正並填理由）'),...(it.length?it.map(y=>el('div',{},el('b',{textContent:(y.company||'')+'／'+(y.title||'')}),el('span',{className:'dim',textContent:'（'+y.period+'）'}),'：可能是 '+y.type+(y.reason?'（'+y.reason+'）':''))):[el('div',{className:'dim',textContent:'AI 沒有提出建議'})])))}),out)}
function showDetail(d){const box=$('#rdetail');if(!box)return;
if(!d){box.replaceChildren(el('div',{className:'rdcard'},el('h3',{textContent:'所選候選人'}),el('p',{className:'dim',textContent:'清單沒有符合條件的人。調整搜尋或篩選後，點清單中的一列，這裡會顯示履歷摘要、必要條件證據與覆核狀態。'})));return}
const kv=(k,v)=>v?[el('dt',{textContent:k}),el('dd',{},v)]:[];
const exps=d.experiences.map(x=>x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'+(x.duties?'：'+x.duties:''));
const expNode=exps.length?el('div',{},...exps.slice(0,3).map(x=>el('div',{textContent:'· '+x.split('：')[0]})),exps.length>3||d.experiences.some(x=>x.duties)?cellPop('看完整工作經歷','工作經歷（'+exps.length+' 段）',exps):''):(d.freeTextExperience?cellPop('敘述文字（點開看）','工作經歷（敘述文字）',[d.freeTextExperience]):'');
const sum=el('dl',{className:'rdkv'},...kv('聯絡',[d.phone,d.email].filter(Boolean).join(' · ')),...kv('居住地',d.residence+(d.commute?'（通勤：'+d.commute+'）':'')),
...kv('投遞',d.firstReceivedAt.slice(0,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+' 次':'')),...kv('學歷',d.education.join('；')),...kv('正職年資',d.fulltime),
...kv('技能',d.skills),...kv('證照',d.certs),...kv('語言',d.languages),...kv('期望薪資',d.desiredSalary),...kv('可到職日',d.availableDate),...kv('工作經歷',aiExp(d,expNode)),
...kv('非正職',d.otherExperienceNotes.join('；')),...kv('排班',d.screeningAnswer));
const warn=d.warnings.length||d.securityFlags.length?el('div',{style:'margin-top:6px'},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):''):'';
const jobs=d.jobs.map(j=>{const r=side.jr.get(j.candidateKey),c=side.cand.get(j.candidateKey);
const head=el('div',{},el('b',{textContent:j.title+'　'}),stp(r&&r.status),r&&r.rank?el('span',{className:'dim',textContent:'　第 '+r.rank+' 名'}):'',r&&r.bonusTotal?el('span',{className:'dim',textContent:'　加分 '+r.bonusCount+'/'+r.bonusTotal}):'');
const must=r&&r.must&&r.must.length?el('div',{},...r.must.map(m=>el('div',{className:'mustl'},stp(m.status),' ',el('b',{textContent:m.label}),el('div',{className:'dim',textContent:m.reason||''}),...(Array.isArray(m.evidence)?m.evidence:(m.evidence?[m.evidence]:[])).slice(0,2).map(htmlLine)))):el('div',{className:'dim',textContent:r?'這個職缺沒有必要條件':'沒有判定結果（未對應職缺或未評分）'});
const rv=c?el('div',{className:'mustl'},el('b',{textContent:'覆核：'}),c.decision?el('span',{className:'stp st-pass',textContent:c.decision}):el('span',{className:'stp st-none',textContent:'尚未覆核'}),c.repliedAt?el('span',{className:'dim',textContent:'　已回覆 '+String(c.repliedAt).slice(0,10)}):'',c.overdue?el('span',{className:'od',textContent:'　逾期（已 '+c.daysElapsed+' '+(c.dayUnit||'天')+'）'}):'',
c.reason?el('div',{className:'dim',textContent:'理由：'+c.reason}):'',c.note?el('div',{className:'dim',textContent:'備註：'+c.note}):'',c.previousReviews&&c.previousReviews.length?el('div',{className:'dim',textContent:'改派前的覆核紀錄 '+c.previousReviews.length+' 筆（在履歷覆核查看）'}):''):'';
return el('div',{className:'rdjob'},head,el('div',{className:'rdsec',style:'margin-top:6px;padding-top:4px'},el('h4',{textContent:'必要條件證據'}),must),rv,
el('div',{className:'rdacts'},el('button',{type:'button',className:'primary',textContent:'到履歷覆核處理',title:'切到「履歷覆核」並篩出這個人（只看這個職缺），在那裡標決定與理由',onclick:()=>window.openReviewFor&&window.openReviewFor(j.code,d.name)})))});
const hr=hitOf(d);const hits=hr?el('div',{className:'rdsec'},el('h4',{textContent:'關鍵字命中（'+hr.matchedCount+' / '+kw.n+'）'}),...hr.conditions.map(hitCell)):'';
const xfer=el('div',{className:'rdacts'},el('button',{type:'button',textContent:'轉介…',title:'人才庫轉介：詢問意願草稿、建立其他職缺的應徵紀錄',onclick:()=>window.openTransfer&&window.openTransfer({key:d.jobs[0]?d.jobs[0].candidateKey:d.key,name:d.name,job:'',applied:d.jobs.map(j=>j.code)})}));
box.replaceChildren(el('div',{className:'rdcard'},el('h3',{textContent:d.name||'（未填姓名）'}),el('div',{className:'dim',textContent:d.jobs.map(j=>j.title).join('、')}),warn,hits,
el('div',{className:'rdsec'},el('h4',{textContent:'履歷摘要'}),sum),el('div',{className:'rdsec'},el('h4',{textContent:'各職缺判定與覆核'}),...jobs),xfer,
innerWidth<1600?el('div',{className:'rdacts'},el('button',{type:'button',textContent:'↑ 回到清單',onclick:()=>$('#rwrap').scrollIntoView({block:'center',behavior:'smooth'})})):''))}
// 履歷資料庫一次顯示約 5 筆（2026-12-11 由 8 改 5），其餘用表格內的捲軸；#rwrap 有 fit8，由 common.js 的 fitWrap() 依實際前 FIT_ROWS 列的高度計算
function fitRows(){window.fitWrap($('#rwrap'))}
window.pageHooks=window.pageHooks||{};window.pageHooks.p1=async()=>{fitRows();await loadSide();showDetail(rdata.find(x=>x.key===selKey)||null)}; // 切回本頁時更新統計與覆核狀態（履歷覆核存檔後才會看到新狀態）
function salaryUi(){const on=['月薪','時薪'].includes($('#rsal').value);$('#rsmin').disabled=!on;$('#rsmax').disabled=!on;if(!on){$('#rsmin').value='';$('#rsmax').value=''}}
for(const id of ['rjob','rch','rcounty','rcs','rsal','ryu','rwarn','rexp','rall'])$('#'+id).onchange=()=>{salaryUi();renderResumes()};
for(const id of ['ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).oninput=renderResumes;
// 搜尋框改完按「搜尋」或 Ctrl+Enter 才搜（與原進階搜尋相同）；條件寫法、範圍一改自動重搜
$('#rq').onkeydown=(e)=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();runKw()}};
$('#rgo').onclick=()=>runKw();
// AI 輔助（2026-12-14）：把搜尋框裡的口語需求轉成條件寫法（每行一個條件），填回搜尋框，由您確認後按「搜尋」
$('#rgo').after(window.aiBtn('search-query','AI 轉成條件',async(bt)=>{const x=await window.aiCall('search-query',{text:$('#rq').value},bt);if(!x.ok)return;if(!x.result.conditions.length){say('AI 沒有轉出條件'+(x.result.note?'：'+x.result.note:''),'err');return}$('#rq').value=x.result.conditions.join(String.fromCharCode(10));say('✦ AI 已轉成條件，請確認後按「搜尋」'+(x.result.note?'（沒有轉成關鍵字：'+x.result.note+'）':''))}));$('#rclr').onclick=()=>{$('#rq').value='';say('');runKw()};$('#rfill').onclick=fillFromJob;
$('#rmode').onchange=()=>runKw();$('#rscopes').addEventListener('change',()=>runKw());
$('#rreset').onclick=()=>{for(const id of ['rjob','rch','rcounty','rcs','rsal','rq','ryr','rcert','rlang','rsmin','rsmax','rwarn','rexp'])$('#'+id).value='';$('#ryu').checked=false;$('#rall').checked=false;$('#rmode').value='all';if(meta)$('#rscopes').querySelectorAll('input').forEach(i=>{i.checked=meta.defaultScopes.includes(i.value)});kw=null;say('');salaryUi();renderResumes()};
$('#rcols').onclick=openColumns;
$('#rview').onchange=()=>{const v=views.find(x=>x.name===$('#rview').value);applySettings(v?v.settings:null)};
window.loadResumes=loadResumes;
loadViews();
loadMeta();
loadResumes();
})();
