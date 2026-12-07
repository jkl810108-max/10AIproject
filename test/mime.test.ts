// #46 非 UTF-8 信件（Big5、GB2312）：標頭編碼字、內文 charset、未編碼 8 位元標頭、附件檔名 RFC 2231
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseEml, decodeWords, filenameOf } from '../src/lib/mime.ts';

const big5 = (s: string) => {
  // 用已知的 Big5 位元組（避免依賴編碼器）：王小明＝A4FD A470 A9FA，履歷＝BC69 BEFA，應徵＝C0B3 BC78
  const map: Record<string, string> = { 王小明: 'a4fda470a9fa', 履歷: 'bc69befa', 應徵: 'c0b3bc78' };
  return Buffer.from(map[s], 'hex');
};
const crlf = (lines: (string | Buffer)[]) => Buffer.concat(lines.map((l) => Buffer.concat([typeof l === 'string' ? Buffer.from(l, 'latin1') : l, Buffer.from('\r\n')])));

describe('#46 非 UTF-8 信件', () => {
  it('Big5 標頭編碼字（B 與 Q）＋Big5 內文（8bit）', () => {
    const subjB = '=?big5?B?' + Buffer.concat([big5('應徵'), big5('履歷')]).toString('base64') + '?=';
    const fromQ = '=?Big5?Q?' + [...big5('王小明')].map((b) => '=' + b.toString(16).toUpperCase()).join('') + '?=';
    const eml = crlf([`From: ${fromQ} <ming@example.com>`, `Subject: ${subjB}`, 'Content-Type: text/plain; charset="big5"', 'Content-Transfer-Encoding: 8bit', '',
      Buffer.concat([Buffer.from('Name: '), big5('王小明')])]);
    const m = parseEml(eml);
    assert.equal(m.subject, '應徵履歷');
    assert.equal(m.fromName, '王小明');
    assert.equal(m.fromAddr, 'ming@example.com');
    assert.match(m.textPlain, /Name: 王小明/);
  });
  it('未編碼的 Big5 標頭：依信件宣告的 charset 解讀', () => {
    const eml = crlf([Buffer.concat([Buffer.from('Subject: '), big5('履歷')]), 'Content-Type: text/plain; charset=big5', '', 'hi']);
    assert.equal(parseEml(eml).subject, '履歷');
  });
  it('GB2312 標頭與 base64 內文', () => {
    const gb = Buffer.from('d3a6c6b8', 'hex'); // 应聘
    const eml = crlf([`Subject: =?gb2312?B?${gb.toString('base64')}?=`, 'Content-Type: text/plain; charset=gb2312', 'Content-Transfer-Encoding: base64', '', gb.toString('base64')]);
    const m = parseEml(eml);
    assert.equal(m.subject, '应聘');
    assert.equal(m.textPlain, '应聘');
  });
  it('相鄰編碼字的位元組先接起來再轉（中文字被拆在兩段）', () => {
    const b = Buffer.from('履歷', 'utf8');
    const s = `=?UTF-8?B?${b.subarray(0, 2).toString('base64')}?= =?UTF-8?B?${b.subarray(2).toString('base64')}?=`;
    assert.equal(decodeWords(s), '履歷');
    assert.equal(decodeWords('A =?UTF-8?Q?=E5=B1=A5?= B'), 'A 履 B', '編碼字前後的一般文字照留');
  });
  it('附件檔名 RFC 2231：filename*=UTF-8\'\'%XX、分段 filename*0*=、Big5', () => {
    assert.equal(filenameOf("attachment; filename*=UTF-8''%E5%B1%A5%E6%AD%B7.pdf", ''), '履歷.pdf');
    assert.equal(filenameOf("attachment; filename*0*=UTF-8''%E5%B1%A5; filename*1*=%E6%AD%B7; filename*2=.pdf", ''), '履歷.pdf');
    assert.equal(filenameOf("attachment; filename*=big5''%BC%69%BE%FA.docx", ''), '履歷.docx');
    assert.equal(filenameOf('attachment; filename="=?UTF-8?B?5bGl5q23LnBkZg==?="', ''), '履歷.pdf');
    assert.equal(filenameOf('', 'application/pdf; name="cv.pdf"'), 'cv.pdf');
    assert.equal(filenameOf('inline', 'text/plain; charset=utf-8'), undefined);
  });
  it('UTF-8 信件照舊；sha256 用原始位元組', () => {
    const eml = Buffer.from('Subject: =?UTF-8?B?5bGl5q23?=\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n王小明\r\n', 'utf8');
    const m = parseEml(eml);
    assert.equal(m.subject, '履歷');
    assert.match(m.textPlain, /王小明/);
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
  });
});
