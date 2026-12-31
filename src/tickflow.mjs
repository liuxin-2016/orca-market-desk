import { HK_MINUTE } from './hk-session.mjs';
import { BATCH_LIMIT, isActiveSession, marketQuoteTime, marketSession, quoteRegion, QUOTE_REFRESH, tickflowCode } from './market-session.mjs';

export const tickflowSecret = 'tickflow-api-key';
const cacheKey = 'tickflow-hk-snapshots-v1';
const endpoint = 'https://api.tickflow.org/v1/quotes';
const minuteBudget = 6;
const source = 'TickFlow · 行情快照';
const messages = {
  offline: '无法连接 TickFlow。',
  rate_limit: 'TickFlow 限流，稍后可刷新。',
  entitlement: 'TickFlow 凭据或行情权限不可用。',
  response: 'TickFlow 暂未返回有效行情。'
};

// 仅接受有限的真实数字；缺失、负数或价格为零时不补造行情字段。
function number(value, allowZero = false) {
  return Number.isFinite(value) && (allowZero ? value >= 0 : value > 0) ? value : null;
}

// 按证券代码、地区及币种解析快照，丢弃无效、重复或未来的记录，返回按自选代码索引的数据。
export function parseSnapshots(body, now, symbols) {
  const quotes = {};
  if (!Array.isArray(body?.data)) return quotes;
  for (const symbol of symbols) {
    // 每个代码独立核对，反序或部分返回时不会把价格交给另一只证券。
    const rows = body.data.filter((row) => row?.symbol === tickflowCode(symbol));
    if (rows.length !== 1) continue;
    const row = rows[0];
    const close = number(row.last_price);
    const timestamp = row.timestamp;
    const currency = { CN: 'CNY', HK: 'HKD', US: 'USD' }[row.region];
    if (row.region !== quoteRegion(symbol) || (row.currency != null && row.currency !== currency) ||
        !close || !Number.isSafeInteger(timestamp) ||
        timestamp < Date.UTC(2000, 0, 1) || timestamp > now + HK_MINUTE) continue;
    const previous = number(row.prev_close);
    const change = previous === null ? null : close - previous;
    quotes[symbol] = {
      close, previous, change, percent: previous === null ? null : change / previous * 100, timestamp,
      open: number(row.open), high: number(row.high), low: number(row.low), volume: number(row.volume, true),
      session: ['pre_market', 'regular', 'after_hours', 'closed', 'halted', 'lunch_break'].includes(row.session)
        ? row.session : null,
      delayed: row.delayed === true || row.is_delayed === true
    };
  }
  return quotes;
}

// 解析 Retry-After 秒数或 HTTP 日期；无有效值时由指数退避兜底。
function retryDelay(header, now) {
  if (!header) return 0;
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isSafeInteger(delay) ? Math.max(0, delay) : 0;
}

// 返回全插件共同的最早请求时间，使用滚动一分钟预算并为同一 API Key 的其他用途留下余量。
function nextRequestAt(state, now) {
  const attempts = state.attempts;
  const budgetAt = attempts.length >= minuteBudget ? attempts.at(-minuteBudget) + HK_MINUTE : 0;
  return Math.max(now, (state.attemptAt ?? 0) + QUOTE_REFRESH, state.blockedUntil ?? 0, budgetAt);
}

// 优先交易中的市场。手动整轮刷新只取本轮尚未尝试的标的，逐批补到尾部。
function eligibleSymbols(state, symbols, mode, focus, now, sweep) {
  const active = [];
  const other = [];
  const sessions = {};
  for (const symbol of symbols) {
    const region = quoteRegion(symbol);
    if (state.denied[region] > now) continue;
    const market = sessions[region] ??= marketSession(region, now);
    const attempted = state.bySymbol[symbol] ?? 0;
    if (sweep && attempted >= sweep) continue;
    if (isActiveSession(market)) active.push(symbol);
    else if (mode === 'manual' || (market.finalAt && now >= market.finalAt && attempted < market.finalAt) ||
      (mode === 'open' && (!attempted || (market.expected && marketQuoteTime(attempted, region).slice(0, 10) < market.expected)))) {
      other.push(symbol);
    }
  }
  // 手动刷新可显式照顾当前选中的休市证券，其余请求优先留给正在交易的市场。
  if (active.length && mode === 'manual' && other.includes(focus)) active.push(focus);
  return active.length ? active : other;
}

// 当前选股优先，剩余按最久未请求排序；多市场权限冲突时短期按地区分批确认。
function planBatch(state, symbols, focus, now) {
  const ordered = [...symbols].sort((a, b) => (a === focus ? -1 : b === focus ? 1 :
    (state.bySymbol[a] ?? 0) - (state.bySymbol[b] ?? 0))); // 同一证券之外，优先补最久没覆盖的自选。
  if (state.isolateUntil > now && ordered.length) {
    // 隔离期间按最久未取价的证券选择地区，避免焦点令其他市场一直排队。
    const oldest = symbols.reduce((a, b) => (state.bySymbol[a] ?? 0) <= (state.bySymbol[b] ?? 0) ? a : b);
    const region = quoteRegion(oldest);
    return ordered.filter((symbol) => quoteRegion(symbol) === region).slice(0, BATCH_LIMIT); // 权限未知时不让一个地区阻断其他地区。
  }
  return ordered.slice(0, BATCH_LIMIT);
}

// 单一 worker 内合并全部市场的行情请求，密钥只用于官方 HTTPS 请求头。
export function createTickflow(orca, fetcher = fetch, clock = Date.now) {
  let state;
  let inFlight;

  // 存储失败时继续保留本次会话缓存与节流，避免反复请求或丢弃当前报价。
  async function save() {
    try { await orca.storage.set(cacheKey, state); } catch {}
  }

  // 持久化全部面板共有的请求窗口及每证券轮转进度，限流和权限错误分别处理。
  async function refresh(key, symbols, roster, now) {
    state.attemptAt = now;
    const retained = new Set(roster);
    for (const table of [state.bySymbol, state.quotes, state.errors]) {
      for (const symbol of Object.keys(table)) if (!retained.has(symbol)) delete table[symbol];
    }
    for (const symbol of symbols) state.bySymbol[symbol] = now;
    state.attempts = state.attempts.filter((time) => time > now - HK_MINUTE); // 保留仍在滚动窗口内的请求。
    state.attempts.push(now);
    await save();
    let incoming;
    let error;
    let delay = 0;
    try {
      const codes = new Set(symbols.map(tickflowCode));
      const response = await fetcher(endpoint + '?symbols=' + [...codes].join(','), {
        headers: { 'x-api-key': key, Accept: 'application/json' },
        redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(9000)
      });
      if (response.status === 429) {
        error = 'rate_limit';
        delay = retryDelay(response.headers.get('Retry-After'), clock());
      } else if (response.status === 401) error = 'entitlement';
      else if (response.status === 403) {
        const regions = new Set(symbols.map(quoteRegion));
        if (regions.size === 1) state.denied[regions.values().next().value] = clock() + 60 * HK_MINUTE;
        else state.isolateUntil = clock() + 5 * HK_MINUTE;
      }
      else if (!response.ok) error = 'offline';
      else {
        try { incoming = parseSnapshots(await response.json(), clock(), symbols); } catch {}
      }
    } catch {
      error = 'offline';
    }
    state.failure = error ?? null;
    if (error) {
      state.failures = Math.min((state.failures ?? 0) + 1, 8);
      // 限流至少退避 15 分钟并服从更长的服务端要求；授权失败减少无效重试。
      const minimum = error === 'rate_limit' ? 15 * HK_MINUTE : error === 'entitlement' ? 60 * HK_MINUTE : 30000;
      state.blockedUntil = clock() + Math.max(delay, Math.min(4 * 60 * HK_MINUTE, minimum * 2 ** (state.failures - 1)));
    } else {
      state.failures = 0;
      state.blockedUntil = 0;
    }
    for (const symbol of symbols) {
      const quote = incoming?.[symbol];
      const previous = state.quotes[symbol];
      if (quote && quote.timestamp >= (previous?.timestamp ?? 0)) {
        state.quotes[symbol] = quote;
        delete state.errors[symbol];
      } else {
        state.errors[symbol] = error ?? (state.denied[quoteRegion(symbol)] > now ? 'entitlement' : 'response');
      }
    }
    await save();
  }

  // 恢复旧版港股缓存并迁移轮转状态。普通请求最多取一批，分页补读缓存不消耗配额。
  async function load(symbols, mode, focus, sweep) {
    if (!state) {
      let saved;
      try { saved = await orca.storage.get(cacheKey); } catch {}
      const bySymbol = { ...saved?.bySymbol };
      for (const symbol of saved?.attempted ?? Object.keys(saved?.quotes ?? {})) {
        bySymbol[symbol] ??= saved?.attemptAt ?? 0;
      }
      state = {
        ...saved, quotes: saved?.quotes ?? {}, errors: saved?.errors ?? {},
        bySymbol, denied: saved?.denied ?? {},
        attempts: saved?.attempts ?? (saved?.attemptAt ? [saved.attemptAt] : [])
      };
    }
    let key;
    let unavailable = false;
    try { key = await orca.secrets.get(tickflowSecret); } catch { unavailable = true; }
    if (!key) return { configured: false, unavailable };
    if (mode === 'cache') return { configured: true, fetched: false };
    const now = clock();
    // 系统时钟回拨时结束已过期的手动轮次，避免始终判为“尚未请求”。
    if (sweep > now) return { configured: true, fetched: false };
    const eligible = eligibleSymbols(state, symbols, mode, focus, now, sweep);
    const plan = nextRequestAt(state, now) <= now ? planBatch(state, eligible, focus, now) : [];
    const fetched = Boolean(plan.length);
    if (fetched) await refresh(key, plan, symbols, now);
    return { configured: true, fetched, requested: plan };
  }

  // 按当前窗口或实际更新的证券返回快照，附独立的休市和手动整轮进度。
  function results(symbols, mode, focus, { configured, unavailable, requested = [] }, view, sweep) {
    const entries = {};
    const now = clock();
    const nextAt = nextRequestAt(state, now);
    const blocked = state.blockedUntil > now ? state.failure : null;
    const visible = view === 'delta' ? new Set([...requested, ...(focus ? [focus] : [])]) : view ?? symbols;
    for (const symbol of visible) {
      const snapshot = state.quotes[symbol];
      if (!configured && !snapshot && !unavailable) continue;
      const code = configured ? blocked ?? state.errors[symbol] : 'entitlement';
      entries[symbol] = { kind: 'snapshot', source };
      if (snapshot) entries[symbol].snapshot = snapshot;
      if (code) {
        entries[symbol].error = { code, message: messages[code] };
        if (snapshot) entries[symbol].stale = true;
      }
    }
    // 没有活跃市场时，继续补齐打开或收市时未覆盖的证券；活跃市场按正常节拍接着轮转。
    const pending = configured && (mode === 'open' || mode === 'auto') ? eligibleSymbols(state, symbols, mode, focus, now) : [];
    const deferred = pending.length > 0 &&
      !pending.some((symbol) => isActiveSession(marketSession(quoteRegion(symbol), now))); // 常规交易无需等待补齐信号。
    const manualPending = sweep && sweep <= now && configured && eligibleSymbols(state, symbols, 'manual', focus, now, sweep).length > 0;
    return { entries, nextAt, deferred, ...(sweep ? { manualPending } : {}) };
  }

  // 全部面板共享进行中的批次，回执窗口互不影响；手动刷新遇到只读批次时重新检查配额。
  async function batch(symbols, mode, focus, view, sweep) {
    if (!symbols.length) return { entries: {} };
    if (inFlight) {
      const shared = inFlight;
      const result = await shared.work;
      if (mode === 'manual' && shared.mode !== 'manual' && result.configured && !result.fetched) {
        return batch(symbols, mode, focus, view, sweep);
      }
      return results(symbols, mode, focus, result, view, sweep);
    }
    try {
      inFlight = { mode, work: load(symbols, mode, focus, sweep) };
      return results(symbols, mode, focus, await inFlight.work, view, sweep);
    } finally {
      inFlight = null;
    }
  }

  return { batch };
}
