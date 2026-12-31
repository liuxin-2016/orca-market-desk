import { codeSymbol } from './data.mjs';
import { createCachedDirectory } from './directory-cache.mjs';
import { loadHkAliases } from './hk-aliases.mjs';
import { fold } from './search.mjs';

const endpoint = 'https://free-api.tickflow.org/v1/exchanges/HK/instruments';
const maxBytes = 4 * 1024 * 1024;
const minimum = 1200;
const maximum = 6000;
const { names, seed } = loadHkAliases();

// 仅接收有有效名称的可展示字段；供应商错误正文和其它扩展数据不进入目录。
function label(value) {
  return typeof value === 'string' && value.trim().length <= 360 && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';
}

// 过滤供应商未采用的跨币种代码或明确标记退市、停牌退市及非股票型证券。
export function parseTickflowHk(body) {
  if (body?.exchange !== 'HK' || !Array.isArray(body.data) || body.count !== body.data.length ||
      body.count < minimum || body.count > 20000) throw new Error('directory_shape');
  const rows = [];
  for (const item of body.data) {
    if (!item || item.exchange !== 'HK' || item.region !== 'HK' ||
        typeof item.code !== 'string' || item.symbol !== item.code + '.HK') throw new Error('directory_shape');
    const symbol = codeSymbol('XHKG', item.code);
    const name = label(item.name);
    if (!symbol || !name || !['stock', 'etf', 'fund'].includes(item.type) ||
        item.currency && item.currency !== 'HKD' || /[-－][RU]$/i.test(name) ||
        item.active === false || item.list_status === 'D' || item.status === 'delisted') continue;
    rows.push([symbol, name, item.type === 'etf' ? 'ETF' : item.type === 'fund' ? '基金' : '股票', 'HKEX', name]);
  }
  if (!validRows(rows)) throw new Error('directory_incomplete');
  return rows;
}

// 核对当前目录或持久快照的规模、身份、字段和重复代码；异常版本交给共享缓存回退。
function validRows(rows) {
  if (rows.length < minimum || rows.length > maximum) return false;
  const seen = new Set();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 5 || typeof row[0] !== 'string' ||
        !/^XHKG:\d{5}$/.test(row[0]) || codeSymbol('XHKG', row[0].slice(5)) !== row[0] ||
        !label(row[1]) || !label(row[4]) || row[3] !== 'HKEX' ||
        !['股票', 'ETF', '基金'].includes(row[2]) || seen.has(row[0])) return false;
    seen.add(row[0]);
  }
  return true;
}

// 通过官方免密主机读取有大小上限的 JSON；不占用现有授权行情额度。
async function loadTickflow(request, signal) {
  const response = await request(endpoint, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) throw new Error('directory_http');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error('directory_size');
    chunks.push(chunk);
  }
  return parseTickflowHk(JSON.parse(Buffer.concat(chunks, size).toString('utf8')));
}

// 转换已授权 Tushare 名录；财务或报价凭据不参与结果存储。
function tushareRows(result) {
  const rows = [];
  for (const [symbol, rawName, rawNames] of result?.data ?? []) {
    const name = label(rawName);
    if (!name) continue;
    rows.push([symbol, label(rawNames) || name, '股票', 'HKEX', name]);
  }
  return validRows(rows) ? rows : null;
}

// 同代码且中文短名一致才合并授权英文名，避免不同时间更新造成复用代码串名。
function alignName(value) {
  return fold(value.replace(/[-－](?:SW|W|S|B)$/i, ''));
}

// 复用美股的恢复、每日更新与持久退避；TickFlow 确定成员，授权 Tushare 补充全称和英文名。
export function createHkDirectory(storage, { request = fetch, licensed, now = Date.now, notify } = {}) {
  // 两个来源各自独立读取。授权不可用时，公开名单仍可独立核验。
  async function load({ signal }) {
    const [publicResult, licensedResult] = await Promise.allSettled([loadTickflow(request, signal), licensed?.()]);
    const extra = tushareRows(licensedResult.value);
    if (publicResult.status !== 'fulfilled') {
      if (extra) return { rows: extra, source: 'Tushare' };
      throw new Error('directory_offline');
    }
    if (!extra) return { rows: publicResult.value, source: 'TickFlow' };
    const enriched = new Map();
    for (const row of extra) enriched.set(row[0], row);
    // 只补名称，证券类型、代码和在市成员仍使用可独立验证的主目录。
    const rows = publicResult.value.map((row) => {
      const match = enriched.get(row[0]);
      return match && alignName(row[4]) === alignName(match[4]) ? [row[0], match[1], row[2], row[3], row[4]] : row;
    });
    return { rows, source: 'TickFlow + Tushare' };
  }

  return createCachedDirectory(storage, { market: 'hk', seed, aliases: names, validateRows: validRows, load, now, notify });
}
