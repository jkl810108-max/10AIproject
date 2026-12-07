// 「履歷資料表」分頁（p1；下方的進階搜尋在 search.js）。2026-12-07 從 server.ts 的 PAGE 拆出。
// 同一人跨職缺、跨管道合併成一列；篩選條件與履歷覆核共用 window.matchResume；一次顯示約 8 筆，其餘用表格內捲軸。
(function () {
let rdata=[],rtok=0;
async function loadResumes(){const j=await (await fetch('/api/resumes')).json();rdata=Array.isArray(j)?j:[];const sel=$('#rjob');const cur=sel.value;sel.replaceChildren(new Option('全部',''));[...new Map(rdata.flatMap(d=>d.jobs.map(j=>[j.code,j.title])))].sort((a,b)=>a[0]<b[0]?-1:1).forEach(([c,t])=>sel.add(new Option(t,c)));sel.value=cur;const cc=$('#rch'),cv=cc.value;cc.replaceChildren(new Option('全部',''));[...new Set(rdata.flatMap(d=>d.channels))].sort().forEach(x=>cc.add(new Option(x,x)));cc.value=cv;renderResumes()}
async function renderResumes(){const tok=++rtok;const qk=await window.quickKeys($('#rq').value);if(tok!==rtok)return;const job=$('#rjob').value;const tb=$('#rrows');tb.replaceChildren();let n=0;
const f={qKeys:qk,q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked,cs:$('#rcs').value,ck:$('#rcert').value,lk:$('#rlang').value,st:$('#rsal').value,lo:$('#rsmin').value,hi:$('#rsmax').value};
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
tb.append(el('tr',{},el('td',{className:'jobs',textContent:d.jobs.map(j=>j.title).join('\n')}),nameCell,el('td',{},el('div',{textContent:d.phone+(d.residence?' · '+d.residence:'')}),el('div',{className:'sub',textContent:d.email})),el('td',{},ship),
el('td',{},d.education.length?cellPop(d.education[0]+(d.education.length>1?' 等'+d.education.length+'項':''),'學歷',d.education):none()),el('td',{},cellPop(d.fulltime||'—','正職年資：'+(d.fulltime||'—'),ftLines,true)),
el('td',{},d.skills?cellPop(d.skills,'技能',splitList(d.skills)):none()),el('td',{},d.certs?cellPop(d.certs,'證照',splitList(d.certs)):none()),el('td',{},d.languages?cellPop(d.languages,'語言',splitList(d.languages)):none()),
el('td',{textContent:d.desiredSalary}),el('td',{textContent:d.availableDate}),el('td',{},d.portfolioUrls.length?more(d.portfolioUrls[0],d.portfolioUrls):none()),el('td',{},ex),
el('td',{},warnBtn(d,false),d.securityFlags.length?tipBtn(' 🛡夾帶指令','sec','夾帶指令（已忽略、未採用，請人工留意）',d.securityFlags):'')))}
$('#rcount').textContent='符合 '+n+' / 共 '+rdata.length+' 位（同一人投多個職缺或多個管道已合併為一列；點紅色 ⚠（需要處理）或灰色 ⓘ（僅供參考）可看提醒內容，再點一次關閉）';fitRows()}
// 履歷資料表一次顯示約 8 筆，其餘用表格內的捲軸（2026-12-07 依使用者要求）；列高不一，依實際前 8 列的高度計算
const SHOW_ROWS=8;function fitRows(){const w=$('#rwrap');if(!w||w.offsetParent===null)return;const rows=[...w.querySelectorAll('tbody tr')];let h=w.querySelector('thead').offsetHeight;rows.slice(0,SHOW_ROWS).forEach(r=>{h+=r.offsetHeight});w.style.maxHeight=(h+2)+'px'}
window.addEventListener('resize',fitRows);window.pageHooks=window.pageHooks||{};window.pageHooks.p1=fitRows;
function salaryUi(){const on=['月薪','時薪'].includes($('#rsal').value);$('#rsmin').disabled=!on;$('#rsmax').disabled=!on;if(!on){$('#rsmin').value='';$('#rsmax').value=''}}
for(const id of ['rjob','rch','rcs','rsal','ryu','rwarn','rexp'])$('#'+id).onchange=()=>{salaryUi();renderResumes()};
for(const id of ['ryr','rcert','rlang','rsmin','rsmax'])$('#'+id).oninput=renderResumes;
let rqT;$('#rq').oninput=()=>{clearTimeout(rqT);rqT=setTimeout(renderResumes,250)};
$('#radv').onclick=(e)=>{e.preventDefault();showPage('p7');window.openAdvancedSearch({q:$('#rq').value,ch:$('#rch').value,yr:$('#ryr').value,yu:$('#ryu').checked})};
$('#rreset').onclick=()=>{for(const id of ['rjob','rch','rcs','rsal','rq','ryr','rcert','rlang','rsmin','rsmax','rwarn','rexp'])$('#'+id).value='';$('#ryu').checked=false;salaryUi();renderResumes()};
window.loadResumes=loadResumes;
loadResumes();
})();
