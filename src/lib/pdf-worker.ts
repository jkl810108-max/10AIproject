// PDF 文字擷取的獨立子程序：從 stdin 讀入 PDF，把 JSON 結果寫到 stdout。
// 為什麼獨立：不受信任的 PDF 在隔離的程序裡解析，有逾時與記憶體上限保護；也讓匯入流程維持同步，不必整個改成非同步。
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_PAGES = 20;

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  try {
    const pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)));
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).slice(0, MAX_PAGES);
    process.stdout.write(JSON.stringify({ ok: true, text: pages.join('\n'), pages: pdf.numPages }));
  } catch (e) {
    // 只回報錯誤類型，不輸出內容（內容可能含個資）
    process.stdout.write(JSON.stringify({ ok: false, error: e instanceof Error ? e.name : 'Error' }));
  }
}

await main();
