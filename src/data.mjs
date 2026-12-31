export const markets = {
  US: { label: '美股', currency: 'USD', local: '美东' },
  XSHG: { label: '沪市', currency: 'CNY', local: '北京时间', suffix: 'SHH', pattern: /^(?:60|68)\d{4}$/ },
  XSHE: { label: '深市', currency: 'CNY', local: '北京时间', suffix: 'SHZ', pattern: /^(?:00|30)\d{4}$/ },
  XHKG: { label: '港股', currency: 'HKD', local: '香港时间', suffix: 'HK', pattern: /^\d{1,4}$|^0\d{4}$/ },
  BJSE: { label: '北交所', currency: 'CNY', local: '北京时间', suffix: 'BJ', pattern: /^920\d{3}$/ }
};

// 区分市场及证券代码，保留前导零；港股仅接收港元股票区间并排除美元产品子区间。
export function codeSymbol(exchange, code) {
  if (!Object.hasOwn(markets, exchange) || !markets[exchange].pattern?.test(code)) return null;
  if (exchange === 'XHKG') {
    if (/^0+$/.test(code)) return null;
    code = code.padStart(5, '0');
    if (/^09(?:[0-57]\d{2}|8[0-4]\d)$/.test(code)) return null;
  }
  return exchange + ':' + code;
}

// 将面板输入和旧自选中的美股代码统一为行情源使用的裸代码，保留明确的类别股。
export function normalizeUsCode(value) {
  if (typeof value !== 'string') return null;
  const code = value.normalize('NFKC').trim().toUpperCase().replace(/\.US$/, '').replace(/-([A-Z])$/, '.$1');
  return /^[A-Z][A-Z0-9]*(?:\.[A-Z0-9]+)?$/.test(code) && validSymbol(code) ? code : null;
}

// 解析用于去重、存储与路由的身份；原有美股裸代码无需迁移即可继续使用。
export function listing(symbol) {
  if (typeof symbol !== 'string') return null;
  const [exchange, code] = symbol.split(':');
  if (!code) {
    if (!validSymbol(symbol)) return null;
    return { exchange: 'US', code: normalizeUsCode(symbol) ?? symbol, ...markets.US };
  }
  if (codeSymbol(exchange, code) !== symbol) return null;
  const market = markets[exchange];
  return { exchange, code, ...market, vendor: code + '.' + market.suffix, tushare: exchange === 'XHKG' || exchange === 'BJSE' };
}

export const ranges = [
  { id: 5, label: '5 日' }, { id: 21, label: '21 日' },
  { id: 63, label: '63 日' }, { id: 0, label: '全部' }
];

// 只接受正数价格和非负的整数成交量，防止空字段被误读为零。
export function marketNumber(value, volume = false) {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null;
  const number = Number(value);
  return (volume ? Number.isSafeInteger(number) && number >= 0 : Number.isFinite(number) && number > 0) ? number : null;
}

// 校验供应商的当地交易日期，避免无效日期出现在区间或纵横轴上。
export function isTradingDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// 从官方日线提取有效的真实交易记录，缺失字段保留为空，绝不补齐日线。
export function parseSeries(payload, symbol) {
  const series = payload?.['Time Series (Daily)'];
  if (payload?.['Meta Data']?.['2. Symbol'] !== symbol || !series || typeof series !== 'object') return [];
  const bars = [];
  for (const [date, bar] of Object.entries(series)) {
    const close = marketNumber(bar?.['4. close']);
    if (close === null || !isTradingDate(date)) continue;
    bars.push({
      date, close,
      open: marketNumber(bar?.['1. open']),
      high: marketNumber(bar?.['2. high']),
      low: marketNumber(bar?.['3. low']),
      volume: marketNumber(bar?.['5. volume'], true)
    });
  }
  return recentBars(bars);
}

// 统一排序、去重和截取，保留真实日线，不补齐停牌或节假日。
function recentBars(bars) {
  // 供应商返回次序可能不同，按当地交易日排序。
  bars.sort((a, b) => a.date.localeCompare(b.date));
  return bars.slice(-100);
}

// 依据 Tushare 字段表解析港股或北交所日线，逐行校验代码并保留原始当地日期。
export function parseTushare(payload, listing) {
  const { fields, items } = payload?.data ?? {};
  const required = ['ts_code', 'trade_date', 'close', 'open', 'high', 'low', 'vol', 'pre_close'];
  if (!Array.isArray(fields) || !Array.isArray(items)) return null;
  // 通过字段名找列索引，避免服务端列顺序变化时误读价格。
  const [code, day, close, open, high, low, volume, previous] = required.map((name) => fields.indexOf(name));
  if (code < 0 || day < 0 || close < 0) return null;
  const bars = [];
  const dates = new Set();
  for (const row of items) {
    if (!Array.isArray(row) || row[code] !== listing.vendor || !/^\d{8}$/.test(row[day])) continue;
    const dayCode = String(row[day]);
    const date = dayCode.slice(0, 4) + '-' + dayCode.slice(4, 6) + '-' + dayCode.slice(6);
    const value = marketNumber(row[close]);
    if (value === null || !isTradingDate(date) || dates.has(date)) continue;
    dates.add(date);
    // 北交所的 daily 使用手，港股 hk_daily 使用股，统一为股。
    const units = marketNumber(row[volume]) ?? (row[volume] === 0 || row[volume] === '0' ? 0 : null);
    bars.push({ date, close: value, open: marketNumber(row[open]), high: marketNumber(row[high]), low: marketNumber(row[low]),
      volume: units === null ? null : marketNumber(Math.round(units * (listing.exchange === 'BJSE' ? 100 : 1)), true),
      previous: marketNumber(row[previous]) });
  }
  return recentBars(bars);
}

// 限定证券代码字符与长度，涵盖主流美股类别股的点号或连字符。
export function validSymbol(symbol) {
  return typeof symbol === 'string' && /^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(symbol);
}

// 校验 Alpha Vantage 搜索结果；境内证券必须同时符合地区、币种及官方代码后缀。
export function parseSearch(payload, all = false) {
  if (!Array.isArray(payload?.bestMatches)) return null;
  const matches = new Map();
  for (const row of payload.bestMatches) {
    let symbol = row?.['1. symbol'];
    const type = row?.['3. type'];
    const region = row?.['4. region'];
    const currency = row?.['8. currency'];
    if (!validSymbol(symbol)) continue;
    if (region !== 'United States' || currency !== 'USD') {
      if (!all || !/^China(?:\s*[(\-]?\s*(?:Shanghai|Shenzhen)\)?)?$/i.test(region) || currency !== 'CNY' || type !== 'Equity') continue;
      const [code, suffix] = symbol.split('.');
      symbol = codeSymbol(suffix === 'SHH' ? 'XSHG' : suffix === 'SHZ' ? 'XSHE' : '', code);
      if (!symbol) continue;
    }
    if (type !== 'Equity' && type !== 'ETF') continue;
    if (matches.has(symbol)) continue;
    const name = row['2. name'];
    matches.set(symbol, { symbol, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : symbol, type: type === 'ETF' ? 'ETF' : '股票' });
  }
  return [...matches.values()].slice(0, 12);
}

// 返回实际拥有完整点数的区间；较短序列只显示它能够覆盖的区间和全部。
export function availableRanges(bars) {
  if (!bars.length) return [];
  // 固定区间已有同等点数时只显示该区间和较短区间，避免重复呈现同一条曲线。
  return ranges.filter(({ id }) => id === 0 ? ![5, 21, 63].includes(bars.length) : bars.length >= id);
}

// 按实际交易记录截取所选区间，0 表示全部，缺失交易日不插值。
export function rangeBars(bars, range) {
  return range === 0 ? bars : bars.slice(-range);
}

// 优先使用供应商提供的昨收；缺失时从前一根有效日线取得。
export function summarize(bars) {
  const last = bars.at(-1);
  if (!last) return null;
  const previous = last.previous ?? bars.at(-2)?.close ?? null;
  const change = previous === null ? null : last.close - previous;
  return { ...last, previous, change, percent: change === null ? null : (change / previous) * 100 };
}

