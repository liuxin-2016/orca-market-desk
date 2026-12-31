import { createConnection } from 'node:net';
import { crc32, inflateSync } from 'node:zlib';
import { codeSymbol, isTradingDate, listing, marketNumber, validSymbol } from './data.mjs';
import { failure } from './provider.mjs';

const api = 'https://getmarkethistory.com/api/v1/';
const hkApi = 'https://free-api.tickflow.org/v1/klines';
const shanghai = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const newYork = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short' });
const hongKong = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', dateStyle: 'short' });
const sep = '\x01';
const endFrame = Buffer.from('<![CDATA[]]>\n');
const columns = 'date,code,open,high,low,close,volume,preclose,tradestatus';

// 通过 BaoStock 公开 SDK 的匿名协议读取一页。端点固定，不读取或发送任何个人凭据。
export async function baoRead(kind, args) {
  const socket = createConnection({ host: 'public-api.baostock.com', port: 10030 });
  // 单连接只顺序发一条命令，收到完整帧后立即卸载监听器。
  function exchange(type, expected, parts) {
    const body = parts.join(sep);
    const packet = ['00.9.40', type, String(body.length).padStart(10, '0')].join(sep) + body;
    const checksum = crc32(Buffer.from(packet));
    return new Promise((resolve, reject) => {
      let buffer = Buffer.alloc(0);
      const timer = setTimeout(failed, 5000);
      // 清理本次接收使用的监听器，免得正常关闭后的延迟事件干扰下一条请求。
      function cleanup() {
        clearTimeout(timer);
        socket.off('data', receive).off('error', failed).off('close', failed);
      }
      // 超时、传输中断和异常帧统一返回安全错误。
      function failed() {
        cleanup();
        reject(new Error('BaoStock transport'));
      }
      // 帧可能分多包到达；历史日线压缩帧按响应头给定长度解压。
      function receive(chunk) {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 1024 * 1024) return failed();
        if (!buffer.subarray(-endFrame.length).equals(endFrame)) return;
        cleanup();
        try {
          const [, responseType, length] = buffer.subarray(0, 21).toString().split(sep);
          if (responseType !== expected) throw new Error('Unexpected response');
          const data = responseType === '96'
            ? inflateSync(buffer.subarray(21, 21 + Number(length)), { maxOutputLength: 1024 * 1024 }).toString()
            : buffer.subarray(21, -endFrame.length).toString();
          resolve(data.split(sep));
        } catch (error) {
          reject(error);
        }
      }
      socket.on('data', receive).once('error', failed).once('close', failed);
      socket.write(packet + sep + checksum + '\n');
    });
  }

  try {
    // 公开 SDK 的标准匿名模式不需要注册或密钥。
    const login = await exchange('00', '01', ['login', 'anonymous', '123456', '0']);
    if (login[0] !== '0') return failure('provider');
    const prices = kind === 'series';
    const result = await exchange(prices ? '95' : '45', prices ? '96' : '46',
      [prices ? 'query_history_k_data_plus' : 'query_stock_basic', 'anonymous', '1', '2000', ...args]);
    if (result[0] !== '0') return failure('provider');
    return { data: result[6]?.trim() ? JSON.parse(result[6]).record : [] };
  } catch {
    return failure('offline');
  } finally {
    socket.destroy();
  }
}

// 统一校验交易日和数值，只返回最近 100 条真实记录。
function barsByDate(rows) {
  const bars = new Map();
  for (const row of rows) {
    const close = marketNumber(row.close);
    if (close === null || !isTradingDate(row.date)) continue;
    bars.set(row.date, { date: row.date, close, open: marketNumber(row.open), high: marketNumber(row.high),
      low: marketNumber(row.low), volume: marketNumber(row.volume, true), previous: marketNumber(row.previous) });
  }
  // 两种来源返回的顺序可能不同，统一按当地交易日升序排列。
  return [...bars.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-100);
}

// 初始化免密日线和名称缓存，供没有配置相应供应商凭据的面板直接使用。
export function createOpenFeed(request = fetch, bao = baoRead) {
  const names = new Map();
  let hkRetryAt = 0;
  const hkRequests = [];

  // 只访问 Market History 官方免密接口；偶发连接中断重试一次，限流直接返回。
  async function market(path, params) {
    const url = new URL(path, api);
    url.search = new URLSearchParams(params);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response;
      try {
        response = await request(url, { signal: AbortSignal.timeout(6500), redirect: 'error' });
      } catch {
        continue;
      }
      if (response.status === 404) return failure('no_data');
      if (response.status === 429) return failure('rate_limit');
      if (!response.ok) return failure('provider');
      try { return { data: await response.json() }; } catch { return failure('provider'); }
    }
    return failure('offline');
  }

  // 港股仅请求官方免密日线，分钟预算为同主机的目录更新留有余量。
  async function hkBars(item) {
    const now = Date.now();
    if (now < hkRetryAt) return failure('rate_limit');
    while (hkRequests.length && now - hkRequests[0] >= 60000) hkRequests.shift();
    if (hkRequests.length >= 56) return failure('rate_limit');
    hkRequests.push(now);
    const url = new URL(hkApi);
    url.search = new URLSearchParams({ symbol: item.code + '.HK', period: '1d', count: '100' });
    let response;
    try {
      response = await request(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(9000) });
    } catch { return failure('offline'); }
    if (response.status === 429) {
      const retry = response.headers.get('Retry-After');
      const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry ?? '') - Date.now();
      hkRetryAt = Date.now() + Math.max(60000, Number.isFinite(delay) ? delay : 0);
      return failure('rate_limit');
    }
    if (response.status === 404) return failure('no_data');
    if (!response.ok) return failure('provider');
    let data;
    try { ({ data } = await response.json()); } catch { return failure('provider'); }
    if (!Array.isArray(data?.timestamp) || !Array.isArray(data.close) ||
        data.timestamp.length !== data.close.length || data.close.length > 100) return failure('provider');
    const rows = [];
    for (let i = 0; i < data.timestamp.length; i++) {
      const time = data.timestamp[i];
      if (!Number.isSafeInteger(time) || time < Date.UTC(1990, 0, 1) || time > Date.now()) continue;
      rows.push({ date: hongKong.format(new Date(time)), close: data.close[i],
        open: data.open?.[i], high: data.high?.[i], low: data.low?.[i], volume: data.volume?.[i] });
    }
    const bars = barsByDate(rows);
    return bars.length ? { data: bars, source: 'TickFlow 日线' } : failure('no_data');
  }

  // 分市场读取历史日线。使用规范美股代码或五位港股代码，兼容旧自选格式。
  async function series(symbol) {
    const item = listing(symbol);
    if (!item) return failure('invalid_input');
    let rows;
    let source;
    if (item.exchange === 'US') {
      const result = await market('bars/stocks/us/' + encodeURIComponent(item.code) + '/1d', { format: 'json' });
      if (result.error) return result;
      if (!Array.isArray(result.data?.bars)) return failure('provider');
      rows = [];
      for (const bar of result.data.bars) {
        if (bar.symbol !== item.code || bar.is_gap || !Number.isFinite(Date.parse(bar.timestamp))) continue;
        rows.push({ ...bar, date: newYork.format(new Date(bar.timestamp)) });
      }
      source = 'Market History';
    } else if (['XSHG', 'XSHE'].includes(item.exchange)) {
      const code = (item.exchange === 'XSHG' ? 'sh.' : 'sz.') + item.code;
      const from = shanghai.format(new Date(Date.now() - 180 * 86400000));
      const result = await bao('series', [code, columns, from, shanghai.format(new Date()), 'd', '3']);
      if (result.error) return result;
      rows = [];
      for (const [date, ticker, open, high, low, close, volume, previous, status] of result.data) {
        if (ticker === code && status === '1') rows.push({ date, open, high, low, close, volume, previous });
      }
      source = 'BaoStock';
    } else if (item.exchange === 'XHKG') {
      return hkBars(item);
    } else {
      return failure('market_unavailable');
    }
    const data = barsByDate(rows);
    return data.length ? { data, source } : failure('no_data');
  }

  // 沪深按名称点查公开 BaoStock；美股公开搜索只作为首次下载完整目录前的补充。
  async function search(term, china) {
    const id = (china ? 'CN:' : 'US:') + term.toUpperCase();
    const hit = names.get(id);
    if (hit?.until > Date.now()) return hit.value;
    // BaoStock 的请求正文用分隔符编码，先排除与协议冲突的字符。
    if (china && /[,\x00-\x1f\x7f]/.test(term)) return { data: [] };
    const reply = china ? await bao('search', ['', term]) : await market('search', { dataset: 'stocks/us', q: term, limit: '12' });
    if (reply.error) return reply;
    const data = [];
    if (china) {
      for (const [vendor, name, , , type, status] of reply.data) {
        const symbol = codeSymbol(vendor.startsWith('sh.') ? 'XSHG' : 'XSHE', vendor.slice(3));
        if (symbol && /^(sh|sz)\./.test(vendor) && type === '1' && status === '1') data.push({ symbol, name, type: '股票' });
      }
    } else {
      for (const row of reply.data?.results ?? []) {
        const symbol = row.symbol ?? row.ticker;
        if (row.dataset === 'stocks/us' && (!row.status || row.status === 'active') && validSymbol(symbol)) {
          data.push({ symbol, name: row.name || symbol, type: /\bETF\b/i.test(row.name) ? 'ETF' : '证券' });
        }
      }
    }
    const value = { data: data.slice(0, 12) };
    if (names.size >= 40) names.delete(names.keys().next().value);
    names.set(id, { value, until: Date.now() + 3600000 });
    return value;
  }

  return { series, search };
}
