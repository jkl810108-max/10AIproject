import { connect } from 'node:tls';
import { request } from 'node:https';
import { X509Certificate } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function vault(value: string, save: boolean) {
  const script = "$ErrorActionPreference='Stop';$s=[Console]::In.ReadToEnd();" + (save
    ? 'ConvertFrom-SecureString (ConvertTo-SecureString $s -AsPlainText -Force)'
    : "[Net.NetworkCredential]::new('',(ConvertTo-SecureString $s)).Password");
  const result = spawnSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',script],
    {input:value,encoding:'utf8',windowsHide:true,timeout:10000});
  if (result.status !== 0 || !result.stdout.trim()) throw Error('Windows 無法存取配對資料');
  return result.stdout.trim();
}
const folder = () => join(process.env.LOCALAPPDATA!, 'RecruitAI');
const file = (host:string,port:number) => join(folder(),host+'-'+port+'.dpapi');
export const demoHost = (host:string) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/.test(host);
export const centerBase = (host:string, port:number) => 'https://' + host + (demoHost(host) ? '' : ':' + port);
const demoCodes = new Map<string,string>();
const demoFormat = /^[\w-]{43}$/;
const format = /^[0-9a-f]{64}\.[A-Za-z0-9_-]{43}$/;
export async function pairCenter(host:string,port:number,code:string) {
  if(demoHost(host)){
    if(!demoFormat.test(code)) throw Error('請貼上主機 [8] 顯示的完整 DEMO 連結');
    await centerRequest(new URL(centerBase(host,port)+'/api/tags'),15000,undefined,code);
    demoCodes.set(host,code);
    return;
  }
  if(!format.test(code)) throw Error('請輸入完整配對碼（指紋.裝置金鑰）');
  await centerRequest(new URL('https://'+host+':'+port+'/api/tags'),15000,undefined,code);
  mkdirSync(folder(),{recursive:true});
  writeFileSync(file(host,port),vault(code,true));
}

// 先取得公開憑證並比對帶外配對的指紋。驗證完成前不送出 HTTP 資料。
function certificate(host:string,port:number,pin:string,signal:AbortSignal):Promise<string> {
  return new Promise((resolve,reject)=>{
    const socket=connect({host,port,rejectUnauthorized:false},()=>{
      const peer=socket.getPeerCertificate();
      socket.destroy();
      if(!peer.raw || peer.fingerprint256.replaceAll(':','').toLowerCase()!==pin)
        return reject(Error('憑證指紋不符，已停止連線。請核對主機後重新配對。'));
      resolve(new X509Certificate(peer.raw).toString());
    });
    const abort=()=>socket.destroy();
    signal.addEventListener('abort',abort,{once:true});
    socket.once('close',()=>signal.removeEventListener('abort',abort));
    socket.once('error',()=>reject(Error('無法連到主機，請確認主機 IP、內網共用與連接埠')));
    socket.once('close',()=>reject(Error('主機已中斷連線')));
  });
}
export async function centerRequest(url:URL,timeout:number,body?:unknown,code?:string):Promise<string>{
  const host=url.hostname, port=Number(url.port);
  const demo=demoHost(host);
  if(demo){
    code ??= demoCodes.get(host);
    if(url.port || !code || !demoFormat.test(code)) throw Error('請重新貼上本次完整 DEMO 連結（含 # 後面的內容）');
  } else if(!code){
    try { code=vault(readFileSync(file(host,port),'utf8'),false); }
    catch { throw Error('請先在這台電腦配對主機'); }
  }
  if(!demo && !format.test(code)) throw Error('請重新配對主機');
  const [pin,token]=demo?['',code]:code.split('.');
  const signal=AbortSignal.timeout(timeout);
  const pinned=demo?{}:{ca:await certificate(host,port,pin,signal),
    checkServerIdentity:(_:string,cert:import('node:tls').PeerCertificate)=>cert.fingerprint256.replaceAll(':','').toLowerCase()===pin?undefined:Error('指紋不符')};
  return new Promise((resolve,reject)=>{
    const req=request(url,{agent:false,...pinned,signal,rejectUnauthorized:true,
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},res=>{
        let text='';
        res.setEncoding('utf8');
        res.on('data',s=>{text+=s;});
        res.on('error',()=>reject(Error('主機回應中斷')));
        res.on('end',()=>{
          if(res.statusCode===200) {
            if(demo && !body){
              try { if(!Array.isArray(JSON.parse(text).models)) throw Error(); }
              catch { return reject(Error('請確認 DEMO 網址與主機是否啟動')); }
            }
            return resolve(text);
          }
          if(res.statusCode===401) return reject(Error(demo?'DEMO 連結已失效，請向主機取得新連結':'裝置金鑰錯誤或授權已撤銷'));
          let msg='';
          try{msg=String(JSON.parse(text).error??'').slice(0,200);}catch{}
          reject(Error(msg||'主機無法完成請求'));
        });
      });
    req.on('error',()=>reject(Error(signal.aborted?'主機連線逾時':'主機 HTTPS 驗證或連線失敗')));
    req.end(body?JSON.stringify(body):undefined);
  });
}

