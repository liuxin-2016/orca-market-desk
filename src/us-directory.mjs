import { createCachedDirectory } from './directory-cache.mjs';
import { normalizeUsCode } from './data.mjs';
import { loadUsAliases, offlineEnglish } from './us-aliases.mjs';

const origin = 'https://www.nasdaqtrader.com/dynamic/SymDir/';
const tickflowUs = 'https://free-api.tickflow.org/v1/exchanges/US/instruments';
const daily = 24 * 60 * 60 * 1000;
const maxFileBytes = 4 * 1024 * 1024;
const nasdaqFields = 'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares';
const adr = /\b(?:American Deposit[ao]ry|ADSs?|ADRs?)\b/i;
const excluded = /\b(?:warrants?|rights?|preferred|preference|notes?|bonds?|debentures?|nextshares)\b|认股权证|認股權證|优先股|優先股|债券|債券/i;
const aliases = loadUsAliases();
// 部分交易所条目只提供发行人名称，补充已知的存托凭证身份。
const knownAdr = new Set('TSM UMC ASML ARM TM HMC NVO SHEL BP AZN SNY TTE RIO BHP VALE BABA BILI BIDU JD NTES TME TCOM BEKE ZTO EDU TAL INFY IBN HDB SONY'.split(' '));
const knownFunds = new Set('SPY VOO IVV SPYM QQQ QQQM DIA IWM IWO IWN AVUV AVDV VBR VTI ITOT VT VXUS VEA VWO EEM IEMG EWJ FXI KWEB CQQQ MCHI EWT SCHD VIG VYM DGRO JEPI JEPQ VUG VTV VO VB RSP ARKK SOXX SMH XLK XLF XLE XLV XLY XLP XLI XLC XLU XLB XLRE VNQ BND AGG SGOV BIL SHV SHY IEF TLT GOVT EDV TIP LQD HYG MUB GLD IAU GLDM SLV GDX USO UNG IBIT FBTC GBTC ETHA TQQQ SQQQ UPRO SPXU SOXL SOXS'.split(' '));
const knownVenues = new Map([['BRK.A', 'NYSE'], ['BRK.B', 'NYSE'], ['TSM', 'NYSE'], ['RLI', 'NYSE'], ['SPY', 'ARCA']]);

// 识别交易所文件末尾的生成时间，必须能还原日期，避免发布半个文件或 HTML 错误页。
function fileDate(footer) {
  const parts = /^File Creation Time:\s*(\d\d)(\d\d)(\d{4})(\d\d):?(\d\d)\|+$/.exec(footer);
  if (!parts) return null;
  const [, month, day, year, hour, minute] = parts;
  const value = year + '-' + month + '-' + day + 'T' + hour + ':' + minute + ':00Z';
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) === value.slice(0, 16) ? time : null;
}

// 只处理 Nasdaq 明示开放的 Nasdaq Listed 文件；测试证券、权证和优先股不进入目录。
export function parseListings(text) {
  if (typeof text !== 'string') throw new Error('directory_shape');
  const lines = text.trim().split(/\r?\n/);
  const dated = fileDate(lines.pop());
  if (!dated || lines.shift() !== nasdaqFields) throw new Error('directory_shape');
  if (lines.length < 1800) throw new Error('directory_incomplete');
  const rows = [];
  for (const line of lines) {
    const cells = line.split('|');
    if (cells.length !== 8) throw new Error('directory_shape');
    const [ticker, rawName, , test, , , fund] = cells;
    if (!ticker || !rawName || !/^[YN]$/.test(test) || !/^[YN]$/.test(fund)) throw new Error('directory_shape');
    const symbol = normalizeUsCode(ticker);
    const name = rawName.trim();
    if (test !== 'N' || !symbol || !name || name.length > 360 || /[\x00-\x1f\x7f]/.test(name)) continue;
    const type = fund === 'Y' ? 'ETF' : adr.test(name) || knownAdr.has(symbol) ? 'ADR' : '股票';
    if (type === '股票' && (excluded.test(name) || /\b(?:Acquisition|SPAC)\b.*\bUnits\b/i.test(name))) continue;
    rows.push([symbol, name, type, 'NASDAQ']);
  }
  return { dated, rows };
}

// 核对 TickFlow 的美股身份；交易所未核对时只标为美股，类别按已知标的或供应商名称补充。
export function parseTickflowUs(body) {
  if (body?.exchange !== 'US' || !Array.isArray(body.data) || body.count !== body.data.length || body.count < 4000) {
    throw new Error('directory_shape');
  }
  const rows = new Map();
  for (const item of body.data) {
    if (item?.exchange !== 'US' || item.region !== 'US' || typeof item.code !== 'string' || item.symbol !== item.code + '.US') {
      throw new Error('directory_shape');
    }
    const symbol = normalizeUsCode(item.code);
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!symbol || !name || name.length > 360 || /[\x00-\x1f\x7f]/.test(name) ||
        !['stock', 'etf', 'fund', 'adr'].includes(item.type) || item.active === false || item.status === 'delisted' || item.list_status === 'D') continue;
    const type = item.type === 'etf' || item.type === 'fund' || knownFunds.has(symbol) || /\b(?:ETF|ETN)\b/i.test(name) ? 'ETF' :
      item.type === 'adr' || knownAdr.has(symbol) || adr.test(name) ? 'ADR' : '股票';
    if (type === '股票' && (excluded.test(name) || /\b(?:Acquisition|SPAC)\b.*\bUnits\b/i.test(name))) continue;
    if (rows.has(symbol)) throw new Error('directory_duplicate');
    rows.set(symbol, [symbol, offlineEnglish[symbol] ?? name, type, knownVenues.get(symbol) ?? 'US', name]);
  }
  if (!validRows([...rows.values()])) throw new Error('directory_incomplete');
  return rows;
}

// 增量读取官方接口并限制实际响应字节；拒绝重定向和超时，接口无需密钥或 Cookie。
async function readText(request, url, abort) {
  const signal = AbortSignal.any([abort, AbortSignal.timeout(12000)]);
  const response = await request(url, { redirect: 'error', credentials: 'omit', signal });
  if (!response.ok || !response.body || Number(response.headers.get('Content-Length')) > maxFileBytes) throw new Error('directory_http');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxFileBytes) throw new Error('directory_size');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(ignoreFailure);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

// 忽略清理或状态通知失败，原始错误由主流程处理，供应商正文不会进入回执。
function ignoreFailure() {}

// 根据人工别名合成即时可搜索的基础目录；先标为未核验，载入全量目录后不再单独返回。
function seedInventory() {
  const rows = [];
  for (const [symbol, names] of aliases) {
    rows.push([symbol, offlineEnglish[symbol] ?? names[0], knownFunds.has(symbol) ? 'ETF' : knownAdr.has(symbol) ? 'ADR' : '股票', 'US']);
  }
  return rows;
}

// 核对证券代码、分类、交易所和可选短名，拒绝不可信内容覆盖成功快照。
function validRows(rows) {
  if (rows.length < 4000 || rows.length > 30000) return false;
  const seen = new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || ![4, 5].includes(row.length) || row[0] !== normalizeUsCode(row[0]) || seen.has(row[0]) ||
        typeof row[1] !== 'string' || !row[1].trim() || row[1].length > 360 || !['股票', 'ETF', 'ADR'].includes(row[2]) ||
        typeof row[3] !== 'string' || !/^[A-Z_]{2,12}$/.test(row[3]) ||
        (row.length === 5 && (typeof row[4] !== 'string' || !row[4].trim() || row[4].length > 360))) return false;
    seen.add(row[0]);
  }
  return true;
}

const seed = seedInventory();

// 复用每日更新和私有缓存；来源变更后只恢复新版快照，避免混入旧版供应商数据。
export function createUsDirectory(storage, { request = fetch, now = Date.now, notify } = {}) {
  // 按代码整合两份公开接口数据；只有 Nasdaq 文件提供来源日期，可据此识别回滚。
  async function load({ signal, previous, now }) {
    const [nasdaqText, tickflowText] = await Promise.all([
      readText(request, origin + 'nasdaqlisted.txt', signal),
      readText(request, tickflowUs, signal)
    ]);
    const nasdaq = parseListings(nasdaqText);
    const distinct = parseTickflowUs(JSON.parse(tickflowText));
    if (nasdaq.dated < now - 10 * daily || nasdaq.dated > now + daily || nasdaq.dated < (previous?.stamps[0] ?? 0)) {
      throw new Error('directory_stale');
    }
    for (const row of nasdaq.rows) {
      const localized = distinct.get(row[0])?.[4];
      distinct.set(row[0], localized ? [...row, localized] : row);
    }
    return { rows: [...distinct.values()], stamps: [nasdaq.dated], source: 'TickFlow + Nasdaq Listed' };
  }

  return createCachedDirectory(storage, { market: 'us', seed, aliases, validateRows: validRows, load, stampCount: 1, now, notify });
}
