// Ollama 使用本機、內網 IPv4 或主機的 DEMO 網址連線（SSH 通道由 gputw-connect.bat 在系統外開好）。
// 送進來的內容已在 ai.ts 遮蔽；這裡只負責傳送與把錯誤說清楚。
import { centerBase, centerRequest } from './lib/ai-center.ts';
import type { AiProvider, AiRequest } from './ai.ts';

export class AiError extends Error {
  code: string;
  constructor(code: string, msg: string) { super(msg); this.code = code; }
}

/** 要連的地方：指定的 IP 和 port。 */
export interface AiTarget { center: boolean; host: string; port: number }
async function connectTo<T>({ center, host, port }: AiTarget, use: (base: string) => Promise<T>): Promise<T> {
  return use(center && host !== '127.0.0.1' ? centerBase(host, port) : `http://${host}:${port}`);
}

async function call(url: string, timeoutMs: number, body?: unknown): Promise<string> {
  if (url.startsWith('https://')) {
    try { return await centerRequest(new URL(url),timeoutMs,body); }
    catch(e){throw new AiError('unreachable',e instanceof Error ? e.message : '主機連線失敗');}
  }
  let r: Response, text: string;
  try {
    r = await fetch(url, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    text = await r.text();
  } catch (e) {
    if (e instanceof Error && e.name === 'TimeoutError') throw new AiError('timeout', `AI 超過 ${Math.round(timeoutMs / 1000)} 秒沒有回應`);
    throw new AiError('unreachable', `連不到 ${new URL(url).host}。請確認 IP、連接埠及 Ollama 或 SSH 通道是否正常。跨電腦連線時，主機必須已開放區域網路存取。`);
  }
  if (!r.ok) {
    let msg = '';
    try { msg = String((JSON.parse(text) as { error?: unknown }).error ?? ''); } catch { /* 不是 JSON 就只顯示狀態碼 */ }
    throw new AiError('http', `AI 服務回報錯誤（${r.status}）${msg ? '：' + msg.slice(0, 200) : ''}`);
  }
  return text;
}

/** 主機上已下載的模型名稱。 */
export async function listModels(to: AiTarget, timeoutMs: number): Promise<string[]> {
  const text = await connectTo(to, (base) => call(`${base}/api/tags`, timeoutMs));
  try { return (JSON.parse(text) as { models: Array<{ name: string }> }).models.map((m) => m.name); }
  catch { throw new AiError('bad_output', '這個連接埠有回應，但不是 Ollama'); }
}

/** Ollama 預設的上下文很短，超過會默默截掉開頭；依輸入長度（中文約一字一 token）加上輸出空間開足。 */
const contextFor = (chars: number): number => Math.min(65536, Math.max(8192, Math.ceil((chars + 6000) / 4096) * 4096));

export function ollamaProvider(to: AiTarget): AiProvider {
  return {
    connected: () => true,
    async complete(req: AiRequest): Promise<string> {
      const bad = req.files?.find((f) => !/^image\/(?:png|jpe?g|webp)$/i.test(f.mime) && !/\.(?:png|jpe?g|webp)$/i.test(f.name));
      if (bad) throw new AiError('unsupported', 'Ollama 只能讀圖片（PNG、JPG、WebP），不能直接讀 PDF；請先把掃描檔轉成圖片');
      const system = `${req.instruction}\n回傳的 JSON 格式：${req.output}`;
      const text = await connectTo(to, (base) => call(`${base}/api/chat`, req.timeoutMs, {
        model: req.model, format: 'json', think: false,
        // 逐段回傳：等久一點也不會因為沒有回應標頭而被中斷
        stream: true,
        messages: [{ role: 'system', content: system }, { role: 'user', content: req.input, ...(req.files?.length ? { images: req.files.map((f) => f.data) } : {}) }],
        options: { temperature: 0, num_ctx: contextFor(system.length + req.input.length) },
      }));
      let out = '', done = '';
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let j: { message?: { content?: string }; done?: boolean; done_reason?: string; error?: string };
        try { j = JSON.parse(line); } catch { throw new AiError('bad_output', '這個連接埠有回應，但不是 Ollama'); }
        if (j.error) throw new AiError('http', `AI 服務回報錯誤：${j.error.slice(0, 200)}`);
        out += j.message?.content ?? '';
        if (j.done) done = j.done_reason ?? 'stop';
      }
      if (!done) throw new AiError('unreachable', 'AI 回應到一半中斷，請確認 SSH 通道還開著');
      if (done === 'length') throw new AiError('bad_output', '內容太長，AI 沒有回答完，已不採用');
      return out;
    },
  };
}
