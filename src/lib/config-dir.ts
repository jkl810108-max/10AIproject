// 設定檔資料夾（rules、jobs、synonyms、flags、report 五個評分／統計設定）。
// 正式執行：專案的 config/。
// 自動測試（node --test 會在子程序設 NODE_TEST_CONTEXT）：改用 test/fixtures/config/ 的固定副本，
// 人資在「評分條件設定」或系統分頁改了正式設定，測試結果也不會跟著變。
// 也可用環境變數 RECRUIT_CONFIG_DIR 指定其他資料夾。
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const OFFICIAL = fileURLToPath(new URL('../../config/', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../../test/fixtures/config/', import.meta.url));

export const CONFIG_DIR = process.env.RECRUIT_CONFIG_DIR || (process.env.NODE_TEST_CONTEXT ? FIXTURE : OFFICIAL);
/** 正式的 config/ 資料夾（測試用來檢查正式設定檔仍通過驗證）。 */
export const OFFICIAL_CONFIG_DIR = OFFICIAL;
export const configFile = (name: string): string => join(CONFIG_DIR, name);
