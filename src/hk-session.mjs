const holidays = new Set([
  '2026-01-01', '2026-02-17', '2026-02-18', '2026-02-19', '2026-04-03', '2026-04-06', '2026-04-07',
  '2026-05-01', '2026-05-25', '2026-06-19', '2026-07-01', '2026-10-01', '2026-10-19', '2026-12-25',
  '2027-01-01', '2027-02-08', '2027-02-09', '2027-03-26', '2027-03-29', '2027-04-05', '2027-05-13',
  '2027-06-09', '2027-07-01', '2027-09-16', '2027-10-01', '2027-10-08', '2027-12-27'
]);
const halfDays = new Set([
  '2026-02-16', '2026-12-24', '2026-12-31', '2027-02-05', '2027-12-24', '2027-12-31'
]);
const hour = 3600000;
const day = 24 * hour;
export const HK_MINUTE = 60000;
// 读取香港当地日期、时间和交易日类型；当前证券日历覆盖 2026–2027，未知年份保守停用轮询。
function hkDay(timestamp) {
  const local = new Date(timestamp + 8 * hour);
  const date = local.toISOString().slice(0, 10);
  const weekday = local.getUTCDay();
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  const known = date >= '2026-01-01' && date <= '2027-12-31';
  const closed = weekday === 0 || weekday === 6 || holidays.has(date);
  return { date, minute, known, closed, close: halfDays.has(date) ? 720 : 960 };
}

// 按港交所现货证券时段决定轮询窗口及最近应到的交易日，并预留一分钟接收收市竞价结果。
export function hkSession(now = Date.now()) {
  const today = hkDay(now);
  if (!today.known) return { ...today, phase: 'unknown', expected: null, finalAt: null };
  const { minute, close } = today;
  const finalAt = Date.parse(today.date + 'T00:00:00+08:00') + (close + 11) * HK_MINUTE;
  let phase = 'closed';
  if (!today.closed) {
    if (minute < 570) phase = 'preopen';
    else if (minute < 720 || (minute >= 780 && minute < close)) phase = 'regular';
    else if (minute < close) phase = 'lunch';
    else if (minute < close + 10) phase = 'auction';
  }
  let expected = today.date;
  if (today.closed || phase === 'preopen') {
    expected = null;
    for (let step = 1; step <= 10; step += 1) {
      const past = hkDay(now - step * day);
      if (!past.known) break;
      if (!past.closed) {
        expected = past.date;
        break;
      }
    }
  }
  return { ...today, phase, expected, finalAt: today.closed ? null : finalAt };
}

// 显示供应商毫秒时间戳对应的香港时间，刷新时间只用于内部节流。
export function hkQuoteTime(timestamp) {
  return new Date(timestamp + 8 * hour).toISOString().slice(0, 19).replace('T', ' ');
}

