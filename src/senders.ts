// 寄件網域設定（2026-12-14 依使用者要求）：真實的人力銀行信不是範例網域，由專員在「系統」分頁自己填。
// 內建的範例網域（@bank-a.、@bank-b.、@parttime-c.、@talent-d.、company.example.com）照舊，這裡只是「再加上」；沒有設定時行為與原本完全相同。
// 系統不預填任何真實平台的網域。設定存 config/senders.json（含公司網域，已列入 .gitignore，不上傳）。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { configFile } from './lib/config-dir.ts';

export const SENDER_KEYS = ['A', 'B', 'C', 'D', 'company'] as const;
export type SenderKey = (typeof SENDER_KEYS)[number];
export type Senders = Record<SenderKey, string[]>;

export const SENDER_LABELS: Record<SenderKey, string> = {
  A: 'A 版面（人力銀行，通知信含整份履歷）', B: 'B 版面（人力銀行，通知信含整份履歷）',
  C: 'C 版面（打工平台）', D: 'D 版面（人才網）', company: '公司信箱（同事轉寄、內推）',
};

/** 應徵者常用的公開信箱：填進來會把應徵者的信當成平台或同事的信，一律擋下。 */
const PUBLIC_MAIL = ['gmail.com', 'yahoo.com', 'yahoo.com.tw', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com', 'msn.com', 'pchome.com.tw', 'hinet.net'];

const empty = (): Senders => ({ A: [], B: [], C: [], D: [], company: [] });
let path = configFile('senders.json');

function load(): Senders {
  const s = empty();
  if (!existsSync(path)) return s;
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  for (const k of SENDER_KEYS) if (Array.isArray(raw[k])) s[k] = (raw[k] as unknown[]).map((x) => String(x).toLowerCase());
  return s;
}

/** 就地更新的同一個物件，儲存後立即生效。 */
export const SENDERS: Senders = load();
export function reloadSenders(): void { Object.assign(SENDERS, load()); }
/** 測試用：指向暫存檔，null＝改回設定資料夾。 */
export function setSendersPath(p: string | null): void { path = p ?? configFile('senders.json'); reloadSenders(); }

/** 寄件地址是否屬於清單中的網域（含子網域）。 */
export function inDomains(addr: string, list: string[]): boolean {
  const host = (addr ?? '').trim().toLowerCase().split('@')[1] ?? '';
  return !!host && list.some((d) => host === d || host.endsWith('.' + d));
}

export function validateSenders(input: unknown): { ok: true; value: Senders } | { ok: false; error: string } {
  const raw = (input ?? {}) as Record<string, unknown>;
  const value = empty();
  const seen = new Map<string, SenderKey>();
  for (const k of SENDER_KEYS) {
    for (const item of String(Array.isArray(raw[k]) ? (raw[k] as unknown[]).join('\n') : raw[k] ?? '').split(/[\s,，、;；]+/)) {
      const d = item.trim().toLowerCase().replace(/^.*@/, ''); // 貼整個 Email 也可以，只留網域
      if (!d) continue;
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d)) return { ok: false, error: `「${item}」不是網域（例如 mail.company.com.tw）` };
      if (PUBLIC_MAIL.includes(d)) return { ok: false, error: `「${d}」是應徵者常用的公開信箱，不能設為平台或公司網域` };
      const other = seen.get(d);
      if (other && other !== k) return { ok: false, error: `「${d}」同時填在「${SENDER_LABELS[other]}」和「${SENDER_LABELS[k]}」` };
      seen.set(d, k);
      if (!value[k].includes(d)) value[k].push(d);
    }
  }
  return { ok: true, value };
}

export function saveSenders(input: unknown): { ok: true; senders: Senders } | { ok: false; error: string } {
  const r = validateSenders(input);
  if (!r.ok) return r;
  writeFileSync(path + '.tmp', JSON.stringify(r.value, null, 2) + '\n', 'utf8');
  renameSync(path + '.tmp', path);
  reloadSenders();
  return { ok: true, senders: SENDERS };
}
