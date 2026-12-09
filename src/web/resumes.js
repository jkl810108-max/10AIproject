// 「履歷資料表」分頁（p1；下方的進階搜尋在 search.js）。2026-12-07 從 server.ts 的 PAGE 拆出。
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
[...jm].sort((a,b)=>a[0]<b[0]?-1:1).forEach(([c,t])=>sel.add(new Option(t,c)));sel.value=[...sel.options].some(o=>o.value===cur)?cur:'';const cc=$('#rch'),cv=cc.value;cc.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.channels))].sort().forEach(x=>cc.add(new Option(x,x)));cc.value=cv;renderResumes()}
async function renderResumes(){const tok=++rtok;const qk=await window.quickKeys($('#rq').value);if(tok!==rtok)return;const job=$('#rjob').value;const tb=$('#rrows');tb.replaceChildren();let n=0;
const f={qKeys:qk,q:$('#rq').value,ch:$('#rch').value,yr:window.checkYears($('#ryr')),yu:$('#ryu').checked,cs:$('#rcs').value,ck:$('#rcert').value,lk:$('#rlang').value,st:$('#rsal').value,lo:$('#rsmin').value,hi:$('#rsmax').value};
const wf=$('#rwarn').value,xf=$('#rexp').value;
for(const d of rdata){if(job&&!d.jobs.some(j=>j.code===job))continue;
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
const nameCell=el('td',{},d.name);if(d.sameNameHints.length)nameCell.append(el('div',{className:'warn'},more('👥 同名不同人',d.sameNameHints)));
const ship=cellPop(d.firstReceivedAt.slice(5,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+'次':''),'投遞紀錄（'+d.submissions+' 次）',d.submissionDetails.map(x=>x.receivedAt.slice(0,16).replace('T',' ')+'｜'+x.channel+'｜'+x.jobTitle+(x.forwardedBy?'｜'+x.forwardedBy:'')+(x.receivedAtSource&&x.receivedAtSource!=='mail'?'｜時間來源：'+x.receivedAtSource:'')));
const tr=el('tr',{tabIndex:0,ariaSelected:String(d.key===selKey),className:d.key===selKey?'sel':''},el('td',{className:'jobs',textContent:d.jobs.map(j=>j.title).join('\n')}),nameCell,el('td',{style:'overflow-wrap:anywhere'},el('div',{textContent:d.phone+(d.residence?' · '+d.residence:''),title:d.phone+(d.residence?' · '+d.residence:'')}),el('div',{className:'sub',textContent:d.email}),d.commute?el('div',{className:'sub',textContent:'通勤：'+d.commute,title:'應徵者自填的通勤時間（只顯示，不影響判定）：'+d.commute}):''),el('td',{},ship),
el('td',{},d.education.length?cellPop(d.education[0]+(d.education.length>1?' 等'+d.education.length+'項':''),'學歷',d.education):none()),el('td',{},ftCell(d.fulltime||'—',ftLines)),
el('td',{},d.skills?cellPop(d.skills,'技能',splitList(d.skills)):none()),el('td',{},d.certs?cellPop(d.certs,'證照',splitList(d.certs)):none()),el('td',{},d.languages?cellPop(d.languages,'語言',splitList(d.languages)):none()),
el('td',{textContent:d.desiredSalary}),el('td',{textContent:d.availableDate}),el('td',{},d.portfolioUrls.length?more(d.portfolioUrls[0],d.portfolioUrls):none()),el('td',{},ex),
el('td',{},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):''));
tr.dataset.k=d.key;tr.onclick=(e)=>{if(e.target.closest('button,a,input,select,textarea,.poplink,.tipbtn,.warn,[role=button]'))return;pick(d,tr,true)};tr.onkeydown=(e)=>{if(e.key==='Enter'&&e.target===tr)pick(d,tr,true)};tb.append(tr)}
const curTr=[...tb.querySelectorAll('tr')].find(x=>x.dataset.k===selKey);const cur=curTr&&rdata.find(x=>x.key===selKey);if(!cur){const first=tb.querySelector('tr');const fd=first&&rdata.find(x=>x.key===first.dataset.k);if(fd)pick(fd,first,false);else showDetail(null)}else showDetail(cur);
$('#rcount').textContent='符合 '+n+' / 共 '+rdata.length+' 位（同一人投多個職缺或多個管道已合併為一列；點紅色 ⚠（需要處理）或灰色 ⓘ（僅供參考）可看提醒內容，再點一次關閉）';fitRows()}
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
function showDetail(d){const box=$('#rdetail');if(!box)return;
if(!d){box.replaceChildren(el('div',{className:'rdcard'},el('h3',{textContent:'所選候選人'}),el('p',{className:'dim',textContent:'清單沒有符合條件的人。調整搜尋或篩選後，點清單中的一列，這裡會顯示履歷摘要、必要條件證據與覆核狀態。'})));return}
const kv=(k,v)=>v?[el('dt',{textContent:k}),el('dd',{},v)]:[];
const exps=d.experiences.map(x=>x.company+'／'+x.title+'（'+x.period+'，'+x.type+'，'+x.months+'）'+(x.duties?'：'+x.duties:''));
const expNode=exps.length?el('div',{},...exps.slice(0,3).map(x=>el('div',{textContent:'· '+x.split('：')[0]})),exps.length>3||d.experiences.some(x=>x.duties)?cellPop('看完整工作經歷','工作經歷（'+exps.length+' 段）',exps):''):(d.freeTextExperience?cellPop('敘述文字（點開看）','工作經歷（敘述文字）',[d.freeTextExperience]):'');
const sum=el('dl',{className:'rdkv'},...kv('聯絡',[d.phone,d.email].filter(Boolean).join(' · ')),...kv('居住地',d.residence+(d.commute?'（通勤：'+d.commute+'）':'')),
...kv('投遞',d.firstReceivedAt.slice(0,10)+' · '+d.channels.join('、')+(d.submissions>1?' · '+d.submissions+' 次':'')),...kv('學歷',d.education.join('；')),...kv('正職年資',d.fulltime),
...kv('技能',d.skills),...kv('證照',d.certs),...kv('語言',d.languages),...kv('期望薪資',d.desiredSalary),...kv('可到職日',d.availableDate),...kv('工作經歷',expNode),
...kv('非正職',d.otherExperienceNotes.join('；')),...kv('排班',d.screeningAnswer));
const warn=d.warnings.length||d.securityFlags.length?el('div',{style:'margin-top:6px'},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):''):'';
const jobs=d.jobs.map(j=>{const r=side.jr.get(j.candidateKey),c=side.cand.get(j.candidateKey);
const head=el('div',{},el('b',{textContent:j.title+'　'}),stp(r&&r.status),r&&r.rank?el('span',{className:'dim',textContent:'　第 '+r.rank+' 名'}):'',r&&r.bonusTotal?el('span',{className:'dim',textContent:'　加分 '+r.bonusCount+'/'+r.bonusTotal}):'');
const must=r&&r.must&&r.must.length?el('div',{},...r.must.map(m=>el('div',{className:'mustl'},stp(m.status),' ',el('b',{textContent:m.label}),el('div',{className:'dim',textContent:m.reason||''}),...(Array.isArray(m.evidence)?m.evidence:(m.evidence?[m.evidence]:[])).slice(0,2).map(htmlLine)))):el('div',{className:'dim',textContent:r?'這個職缺沒有必要條件':'沒有判定結果（未對應職缺或未評分）'});
const rv=c?el('div',{className:'mustl'},el('b',{textContent:'覆核：'}),c.decision?el('span',{className:'stp st-pass',textContent:c.decision}):el('span',{className:'stp st-none',textContent:'尚未覆核'}),c.repliedAt?el('span',{className:'dim',textContent:'　已回覆 '+String(c.repliedAt).slice(0,10)}):'',c.overdue?el('span',{className:'od',textContent:'　逾期（已 '+c.daysElapsed+' '+(c.dayUnit||'天')+'）'}):'',
c.reason?el('div',{className:'dim',textContent:'理由：'+c.reason}):'',c.note?el('div',{className:'dim',textContent:'備註：'+c.note}):'',c.previousReviews&&c.previousReviews.length?el('div',{className:'dim',textContent:'改派前的覆核紀錄 '+c.previousReviews.length+' 筆（在履歷覆核查看）'}):''):'';
return el('div',{className:'rdjob'},head,el('div',{className:'rdsec',style:'margin-top:6px;padding-top:4px'},el('h4',{textContent:'必要條件證據'}),must),rv,
el('div',{className:'rdacts'},el('button',{type:'button',className:'primary',textContent:'到履歷覆核處理',title:'切到「履歷覆核」並篩出這個人（只看這個職缺），在那裡標決定與理由',onclick:()=>window.openReviewFor&&window.openReviewFor(j.code,d.name)})))});
box.replaceChildren(el('div',{className:'rdcard'},el('h3',{textContent:d.name||'（未填姓名）'}),el('div',{className:'dim',textContent:d.jobs.map(j=>j.title).join('、')}),warn,
el('div',{className:'rdsec'},el('h4',{textContent:'履歷摘要'}),sum),el('div',{className:'rdsec'},el('h4',{textContent:'各職缺判定與覆核'}),...jobs),
innerWidth<1600?el('div',{className:'rdacts'},el('button',{type:'button',textContent:'↑ 回到清單',onclick:()=>$('#rwrap').scrollIntoView({block:'center',behavior:'smooth'})})):''))}
// 履歷資料表一次顯示約 8 筆，其餘用表格內的捲軸（2026-12-07 依使用者要求）；#rwrap 有 fit8，由 common.js 的 fitWrap() 依實際前 8 列的高度計算
function fitRows(){window.fitWrap($('#rwrap'))}
window.pageHooks=window.pageHooks||{};window.pageHooks.p1=async()=>{fitRows();await loadSide();showDetail(rdata.find(x=>x.key===selKey)||null)}; // 切回本頁時更新統計與覆核狀態（履歷覆核存檔後才會看到新狀態）
function salaryUi(){const on=['月薪','時薪'].includes($('#rsal').value);$('#rsmin').disabled=!on;$('#rsmax').disabled=!on;if(!on){$('#rsmin').value='';$('#rsmax').value=''}}
for(const id of ['rjob','rch','rcs','rsal','ryu','rwarn','rexp'])$('#'+id).onchange=()=>{salaryUi();renderResumes()};
for(const id of ['ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).oninput=renderResumes;
let rqT;$('#rq').oninput=()=>{clearTimeout(rqT);rqT=setTimeout(renderResumes,250)};
$('#radv').onclick=(e)=>{e.preventDefault();showPage('p7');window.openAdvancedSearch({q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked})};
$('#rreset').onclick=()=>{for(const id of ['rjob','rch','rcs','rsal','rq','ryr','rcert','rlang','rsmin','rsmax','rwarn','rexp'])$('#'+id).value='';$('#ryu').checked=false;salaryUi();renderResumes()};
window.loadResumes=loadResumes;
loadResumes();
})();
