// 本機覆核介面。只綁定 127.0.0.1，不連外網；寫入類請求需帶自訂標頭並通過 Host／Origin 檢查，避免被其他網站偷送資料。
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDb } from './db.ts';
import { listCandidates, managerList, rejectionDraft, saveReview } from './review.ts';
import type { ReviewInput } from './review.ts';

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function send(res: ServerResponse, code: number, body: unknown, type = 'application/json; charset=utf-8'): void {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { n += c.length; if (n > 64 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createReviewServer(dbPath: string): Server {
  const db = openDb(dbPath);
  const server = createServer(async (req, res) => {
    try {
      const port = (server.address() as AddressInfo).port;
      const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!okHosts.includes(req.headers.host ?? '')) return send(res, 403, { error: 'Host 不允許' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

      if (req.method === 'GET' && url.pathname === '/') return send(res, 200, PAGE, 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/candidates') return send(res, 200, listCandidates(db));
      if (req.method === 'GET' && url.pathname === '/manager-list') return send(res, 200, renderManagerList(), 'text/html; charset=utf-8');
      if (req.method === 'GET' && url.pathname === '/api/rejection-draft') {
        const r = rejectionDraft(db, url.searchParams.get('key') ?? '');
        return send(res, r.ok ? 200 : 400, r);
      }
      if (req.method === 'POST' && url.pathname === '/api/review') {
        const origin = req.headers.origin;
        if (req.headers['x-requested-by'] !== 'recruit-ui' || (origin && !okHosts.some((h) => origin === `http://${h}`))) return send(res, 403, { error: '請求來源不允許' });
        const input = JSON.parse(await readBody(req)) as ReviewInput;
        const r = saveReview(db, input);
        return send(res, r.ok ? 200 : 400, r);
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 500, { error: err instanceof Error ? err.message : '錯誤' });
    }
  });
  server.on('close', () => db.close());

  function renderManagerList(): string {
    const rows = managerList(db);
    const cell = (s: string) => `<td>${esc(s)}</td>`;
    return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>面試名單（給用人主管）</title>
<style>body{font-family:"Microsoft JhengHei",sans-serif;margin:24px;color:#222}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 10px;font-size:14px;text-align:left;vertical-align:top}th{background:#2f5d8a;color:#fff}.n{color:#666;font-size:13px}</style></head><body>
<h1>面試名單（給用人主管）</h1><p class="n">只列招募專員已勾選「進面試」者；不含聯絡方式，也不含性別、年齡等個人屬性。</p>
<table><tr><th>職缺</th><th>姓名</th><th>學歷</th><th>正職年資</th><th>評分摘要</th><th>專員理由</th><th>作品集／連結</th></tr>
${rows.map((r) => `<tr>${cell(`${r.jobCode} ${r.job}`)}${cell(r.name)}${cell(r.education)}${cell(r.fulltime)}${cell(r.evaluation)}${cell(r.reason)}${cell(r.links.join('\n'))}</tr>`).join('') || '<tr><td colspan="7">目前沒有勾選進面試的人</td></tr>'}</table></body></html>`;
  }
  return server;
}

export function startServer(dbPath: string, port = 3000): Promise<Server> {
  const s = createReviewServer(dbPath);
  return new Promise((resolve) => s.listen(port, '127.0.0.1', () => resolve(s)));
}

const PAGE = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>履歷覆核</title>
<style>
body{font-family:"Microsoft JhengHei",sans-serif;margin:16px;color:#222}h1{font-size:20px;margin:0 0 8px}
.bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:8px 0 12px}select,input,button,textarea{font:inherit;padding:4px 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:6px 8px;font-size:13px;vertical-align:top;text-align:left}th{background:#2f5d8a;color:#fff;position:sticky;top:0}
.od{color:#b00020;font-weight:bold}.warn{color:#a15c00;cursor:help}.sec{color:#b00020;cursor:help}.msg{min-height:1.2em;font-size:13px}.ok{color:#1b7a2b}.err{color:#b00020}
.reason{width:200px}.draft{white-space:pre-wrap;background:#f7f7f7;border:1px solid #ccc;padding:10px;margin-top:10px}
</style></head><body>
<h1>履歷覆核（本機）</h1>
<div class="bar"><label>職缺 <select id="job"><option value="">全部</option></select></label>
<label>狀態 <select id="flt"><option value="">全部</option><option value="todo">尚未決定</option><option value="od">逾期未回覆</option><option value="進面試">進面試</option><option value="備取">備取</option><option value="不適合">不適合</option></select></label>
<a href="/manager-list" target="_blank">開啟給主管的面試名單</a><span class="msg" id="msg"></span></div>
<table><thead><tr><th>職缺</th><th>姓名／聯絡</th><th>管道</th><th>首次投遞</th><th>評分</th><th>提醒</th><th>決定</th><th>理由（必填）</th><th>備註</th><th>已回覆</th><th></th></tr></thead><tbody id="rows"></tbody></table>
<div id="draft"></div>
<script>
const $=(s)=>document.querySelector(s);let data=[];
const el=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p))e[a]=v;e.append(...k);return e};
function say(t,ok){const m=$('#msg');m.textContent=t;m.className='msg '+(ok?'ok':'err')}
async function load(){data=await (await fetch('/api/candidates')).json();const js=[...new Set(data.map(d=>d.jobCode+' '+d.jobTitle))];const sel=$('#job');if(sel.options.length==1)js.forEach(j=>sel.add(new Option(j,j.split(' ')[0])));render()}
function render(){const job=$('#job').value,f=$('#flt').value;const tb=$('#rows');tb.replaceChildren();
for(const d of data){if(job&&d.jobCode!==job)continue;if(f==='todo'&&d.decision)continue;if(f==='od'&&!d.overdue)continue;if(['進面試','備取','不適合'].includes(f)&&d.decision!==f)continue;
const dec=el('select',{},...['','進面試','備取','不適合'].map(v=>new Option(v||'（未決定）',v)));dec.value=d.decision||'';
const rs=el('input',{className:'reason',value:d.reason,placeholder:'一句理由'});const nt=el('input',{value:d.note,placeholder:'備註'});const rp=el('input',{type:'checkbox',checked:!!d.repliedAt,title:d.repliedAt||''});
const tip=[...d.warnings].join('\\n');const stip=d.securityFlags.join('\\n');
const save=el('button',{textContent:'儲存',onclick:async()=>{const r=await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-By':'recruit-ui'},body:JSON.stringify({key:d.key,decision:dec.value||null,reason:rs.value,note:nt.value,replied:rp.checked})});const j=await r.json();if(j.ok){say('已儲存：'+d.name,true);await load()}else say(j.error,false)}});
const letter=d.decision==='不適合'?el('button',{textContent:'婉拒信草稿',onclick:async()=>{const j=await (await fetch('/api/rejection-draft?key='+encodeURIComponent(d.key))).json();$('#draft').replaceChildren(j.ok?el('div',{className:'draft',textContent:'收件人：'+j.to+'\\n主旨：'+j.subject+'\\n\\n'+j.body}):el('div',{className:'err',textContent:j.error}))}}):'';
tb.append(el('tr',{},el('td',{textContent:d.jobCode+' '+d.jobTitle}),el('td',{},d.name,el('br'),el('small',{textContent:d.phone+' '+d.email})),el('td',{textContent:d.channels.join('、')+(d.submissions>1?'（'+d.submissions+'次投遞）':'')}),el('td',{textContent:d.firstReceivedAt.slice(0,16).replace('T',' ')}),
el('td',{textContent:d.status?(d.status+(d.rank?' #'+d.rank:'')):'未評分',title:d.rankReason||''}),
el('td',{},d.overdue?el('span',{className:'od',textContent:'逾期 '+d.daysElapsed+' 天 '}):'',tip?el('span',{className:'warn',textContent:'⚠',title:tip}):'',stip?el('span',{className:'sec',textContent:' 🛡夾帶指令',title:stip}):''),
el('td',{},dec),el('td',{},rs),el('td',{},nt),el('td',{},rp),el('td',{},save,letter)))}}
$('#job').onchange=render;$('#flt').onchange=render;load();
</script></body></html>`;
