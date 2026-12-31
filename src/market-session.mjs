import { listing } from './data.mjs';
import { hkSession, hkQuoteTime, HK_MINUTE } from './hk-session.mjs';

export const QUOTE_REFRESH = 10000;
export const BATCH_LIMIT = 5;
const day = 24 * 60 * HK_MINUTE;
const suffixes = { XHKG: 'HK', XSHG: 'SH', XSHE: 'SZ', BJSE: 'BJ', US: 'US' };
const east = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const mainlandClosures = [
  ['2026-01-01','2026-01-03'], ['2026-02-15','2026-02-23'], ['2026-04-04','2026-04-06'],
  ['2026-05-01','2026-05-05'], ['2026-06-19','2026-06-21'], ['2026-09-25','2026-09-27'], ['2026-10-01','2026-10-07'],
  ['2027-01-01','2027-01-03'], ['2027-02-05','2027-02-13'], ['2027-04-03','2027-04-05'],
  ['2027-05-01','2027-05-05'], ['2027-06-09','2027-06-09'], ['2027-09-15','2027-09-15'], ['2027-10-01','2027-10-07']
];
const usClosures = new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19',
  '2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18',
  '2027-07-05','2027-09-06','2027-11-25','2027-12-24'
]);
const usHalfDays = new Set(['2026-11-27','2026-12-24','2027-11-26']);

// 以已校验的本地身份生成 TickFlow 代码，A 股保留六位代码，美股类别股规范化为供应商写法。
export function tickflowCode(symbol) {
  const item = listing(symbol);
  if (!item?.exchange) return undefined;
  return item.code + '.' + suffixes[item.exchange];
}

// 按地区共享交易日历与权限，代码和交易所仍按精确身份独立验证。
export function quoteRegion(symbol) {
  const exchange = listing(symbol)?.exchange;
  return exchange === 'US' ? 'US' : exchange === 'XHKG' ? 'HK' : exchange ? 'CN' : undefined;
}

// 提取自选中的可报价标的，跨市场轮转的五只上限由 Worker 在发送时执行。
export function snapshotSymbols(watch) {
  const symbols = new Set();
  for (const { symbol } of watch) if (tickflowCode(symbol)) symbols.add(symbol);
  return [...symbols];
}

// 读取交易所墙钟时间；美股使用 IANA 美东时区，避免用固定时差计算夏令时。
export function marketQuoteTime(timestamp, region) {
  if (region !== 'US') return hkQuoteTime(timestamp);
  const fields = {};
  for (const part of east.formatToParts(timestamp)) fields[part.type] = part.value;
  return fields.year + '-' + fields.month + '-' + fields.day + ' ' +
    fields.hour + ':' + fields.minute + ':' + fields.second;
}

// 判断一个当地民用日期是否为沪深京或美股休市日，调休周末也保持休市。
function isClosedDay(date, region) {
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  if (weekday === 0 || weekday === 6) return true;
  return region === 'US' ? usClosures.has(date) : mainlandClosures.some(([from, to]) => from <= date && date <= to); // 对照交易所通告中的闭市日期区间。
}

// 计算当前市场的常规盘、午休、收盘及预期报价日期；未知日历年份暂停自动请求。
export function marketSession(region, now = Date.now()) {
  if (region === 'HK') return hkSession(now);
  const clock = marketQuoteTime(now, region);
  const date = clock.slice(0, 10);
  const minute = Number(clock.slice(11, 13)) * 60 + Number(clock.slice(14, 16));
  const close = region === 'US' ? (usHalfDays.has(date) ? 780 : 960) : 900;
  const closed = isClosedDay(date, region);
  if (date < '2026-01-01' || date > '2027-12-31') return { date, minute, close, closed, phase: 'unknown', expected: null, finalAt: null };
  let phase = 'closed';
  if (!closed) {
    if (minute < 570) phase = 'preopen';
    else if (minute < close) {
      if (region === 'CN' && minute >= 690 && minute < 780) phase = 'lunch';
      else phase = region === 'CN' && minute >= 897 ? 'auction' : 'regular';
    }
  }
  let expected = date;
  if (closed || phase === 'preopen') {
    expected = null;
    const civil = Date.parse(date + 'T00:00:00Z');
    for (let step = 1; step <= 12; step += 1) {
      const past = new Date(civil - step * day).toISOString().slice(0, 10);
      if (past < '2026-01-01') break;
      if (!isClosedDay(past, region)) { expected = past; break; }
    }
  }
  // 在收市后一整分钟补取报价；当前时钟已转换为当地分钟，偏移随夏令时自动变化。
  const finalAt = closed ? null : now - now % HK_MINUTE + (close + 1 - minute) * HK_MINUTE;
  return { date, minute, close, closed, phase, expected, finalAt };
}

// 只有常规交易和收盘集合竞价参与高频更新，盘前盘后仅支持按需查看。
export function isActiveSession({ phase }) {
  return phase === 'regular' || phase === 'auction';
}

// 根据供应商性质、报价所属时段和实际年龄标注行情，盘前、盘后或停牌价不当作常规交易报价。
export function quoteStatus(quote, region, now = Date.now()) {
  const current = marketSession(region, now);
  const quoted = marketSession(region, quote.timestamp);
  const qualified = quote.delayed ? ' · 延迟快照' : ' · 最近快照';
  if (current.phase === 'unknown') return '日历待更新' + qualified;
  if (current.expected && quoted.date < current.expected) return '旧数据' + qualified;
  if (quote.session === 'halted') return '停牌' + qualified;
  if (quote.session === 'pre_market') return '盘前' + qualified;
  if (quote.session === 'after_hours') return '盘外' + qualified;
  if (region === 'US' && !isActiveSession(quoted)) {
    if (quoted.closed) return '非正常时段' + qualified;
    if (quoted.minute === quoted.close) {
      return quote.session === 'closed' && !quote.delayed ? '收盘快照' : '收盘附近' + qualified;
    }
    return (quoted.minute < 570 ? '盘前' : '盘外') + qualified;
  }
  if (current.phase === 'lunch') return '午休' + qualified;
  if (isActiveSession(current)) {
    const label = current.phase === 'auction' ? '收市竞价时段' : '交易时段';
    if (quote.delayed) return label + qualified;
    if (!isActiveSession(quoted) || now - quote.timestamp > HK_MINUTE) return label + ' · 快照时间较早';
    return label + ' · 近期快照';
  }
  const label = current.phase === 'preopen' ? '开市前' : current.closed ? '休市' : '已收市';
  const closing = quote.session === 'closed' && !quoted.closed && quoted.minute >= quoted.close + (region === 'HK' ? 8 : 0);
  return label + (closing && !quote.delayed ? ' · 收盘快照' : qualified);
}
