// 附件文字擷取（全部在本機執行，不使用雲端 OCR 或外部解析服務）。
// 無法解析的格式回傳明確狀態與原因；原檔一律由匯入流程保存，不會因為解析失敗而消失。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { docxToText, fixCjkRadicals } from './text.ts';

export type AttStatus = 'ok' | 'empty' | 'unsupported' | 'failed';
export interface AttResult { name: string; kind: string; status: AttStatus; text: string; message: string }

const WORKER = fileURLToPath(new URL('./pdf-worker.ts', import.meta.url));
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const TEXT_EXT = new Set(['.txt', '.md', '.csv']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tif', '.tiff', '.webp', '.heic']);
const OFFICE_EXT = new Set(['.doc', '.rtf', '.odt', '.wps']);

const extOf = (name: string): string => /\.[^.\\/]+$/.exec(name.toLowerCase())?.[0] ?? '';

function decodeText(buf: Buffer): string {
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('�')) return utf8.replace(/^﻿/, '');
  try { return new TextDecoder('big5').decode(buf); } catch { return utf8; }
}

/** 同步擷取 PDF 文字：子程序執行，30 秒逾時、記憶體上限 512MB。 */
export function extractPdfSync(data: Buffer): { status: AttStatus; text: string; message: string } {
  if (data.length > MAX_PDF_BYTES) return { status: 'failed', text: '', message: 'PDF 超過 15MB，未解析，請人工檢視原檔' };
  const r = spawnSync(process.execPath, ['--max-old-space-size=512', WORKER], { input: data, timeout: 30_000, maxBuffer: 20 * 1024 * 1024 });
  if (r.error || r.status !== 0) return { status: 'failed', text: '', message: `PDF 解析失敗（${r.error?.name ?? `結束碼 ${r.status}`}），原檔已保存，請人工檢視` };
  try {
    const j = JSON.parse(r.stdout.toString('utf8')) as { ok: boolean; text?: string; error?: string };
    if (!j.ok) return { status: 'failed', text: '', message: `PDF 解析失敗（${j.error ?? '未知'}），原檔已保存，請人工檢視` };
    const text = fixCjkRadicals(j.text ?? '').trim();
    return text ? { status: 'ok', text, message: '' } : { status: 'empty', text: '', message: 'PDF 沒有文字層（可能是掃描檔）。本系統未啟用 OCR，請人工檢視原檔' };
  } catch {
    return { status: 'failed', text: '', message: 'PDF 解析結果無法讀取，原檔已保存，請人工檢視' };
  }
}

export function extractAttachment(name: string, contentType: string, data: Buffer): AttResult {
  const ext = extOf(name);
  const ct = (contentType ?? '').toLowerCase();
  const done = (kind: string, status: AttStatus, text: string, message = ''): AttResult => ({ name, kind, status, text, message });
  try {
    if (ext === '.docx' || ct.includes('wordprocessingml')) {
      const t = docxToText(data).trim();
      return t ? done('Word', 'ok', t) : done('Word', 'empty', '', '檔案中沒有可擷取的文字，請人工檢視原檔');
    }
    if (ext === '.pdf' || ct === 'application/pdf') { const r = extractPdfSync(data); return done('PDF', r.status, r.text, r.message); }
    if (TEXT_EXT.has(ext) || ct.startsWith('text/plain')) { const t = decodeText(data).trim(); return t ? done('文字檔', 'ok', t) : done('文字檔', 'empty', '', '檔案是空的'); }
    if (ext === '.html' || ext === '.htm' || ct === 'text/html') {
      const t = decodeText(data).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').trim();
      return t ? done('HTML', 'ok', t) : done('HTML', 'empty', '', '檔案中沒有可擷取的文字');
    }
    if (OFFICE_EXT.has(ext) || ct === 'application/msword' || ct === 'application/rtf') return done('舊版文件', 'unsupported', '', `不支援 ${ext || ct} 格式（需要 LibreOffice 轉換，本系統未內建）。請另存成 docx 或 PDF，或人工檢視原檔`);
    if (IMAGE_EXT.has(ext) || ct.startsWith('image/')) return done('圖片', 'unsupported', '', '圖片檔。本系統未啟用 OCR，請人工檢視原檔');
    return done('其他', 'unsupported', '', `不支援的附件格式（${ext || ct || '未知'}），原檔已保存，請人工檢視`);
  } catch (e) {
    return done('其他', 'failed', '', `解析失敗（${e instanceof Error ? e.name : 'Error'}），原檔已保存，請人工檢視`);
  }
}
