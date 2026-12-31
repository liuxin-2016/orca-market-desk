import { listing, parseSearch, parseSeries, parseTushare } from './data.mjs';

import { parseDirectory } from './search.mjs';

const endpoint = 'https://www.alphavantage.co/query';
const budget = 25;
const tushareEndpoint = 'https://api.tushare.pro';
const directoryFields = 'ts_code,name,fullname,enname,curr_type';
const hkFields = 'ts_code,trade_date,close,open,high,low,vol,pre_close';

export const messages = {
  not_connected: '行情连接已变更。',
  market_unavailable: '此市场暂无可用的自动收盘行情，仍可加入自选。',
  invalid_key: '供应商未接受此密钥。请检查或替换对应凭据。',
  rate_limit: '行情服务已限流。请等待额度恢复后再试。',
  budget: '已达到该来源的插件每日 25 次请求上限，次日可重试。',
  entitlement: '当前 Tushare 授权不含该接口，或接口访问暂时受限。',
  needs_tushare: '当前来源暂无该证券的报价权限。',
  needs_alpha: '当前来源暂无该证券的报价权限。',
  no_data: '供应商没有返回该证券的有效日线。',
  provider: '行情服务返回了无法使用的数据，请稍后重试。',
  offline: '暂时无法连接行情服务，请检查网络后重试。',
  storage: 'Orca 无法读取或保存插件数据，请重试。',
  invalid_input: '输入有误，请检查后重试。',
  secure_store: 'Orca 的系统密钥库不可用，无法安全保存密钥。'
};

// 构造固定提示的错误回执，供应商正文、请求地址及密钥均不进入日志或 UI。
export function failure(code) {
  return { error: { code, message: messages[code] } };
}

// 识别官方常见的 HTTP 200 限流和鉴权回执，仅用于内部分类。
export function providerError(payload) {
  if (!payload || typeof payload !== 'object') return 'provider';
  const note = payload.Note ?? payload.Information ?? payload['Error Message'];
  if (typeof note !== 'string') return null;
  if (/rate limit|requests per|call frequency|api calls|quota/i.test(note)) return 'rate_limit';
  if (/api key.*(?:invalid|missing)|(?:invalid|missing).*api key|apikey.*invalid/i.test(note)) return 'invalid_key';
  return payload['Error Message'] ? 'no_data' : 'provider';
}

// 识别 Tushare 的鉴权和频控；权限及频率共用错误码时按官方短语区分。
export function tushareError(payload) {
  const { code, msg } = payload ?? {};
  if (code === 0) return null;
  if (/频次|频率|每分钟|每秒|每小时|每天|rate limit/i.test(msg ?? '')) return 'rate_limit';
  if (code === 40101 || /token.*(?:无效|错误|不对)/i.test(msg ?? '')) return 'invalid_key';
  if (code === 40203 || code === 2002) return 'entitlement';
  return 'provider';
}

// 每个来源独立复用缓存、在途请求、额度和冷却状态，测试可注入网络方法。
export function createProvider(orca, request = fetch, tushare = false) {
  const ledgerKey = tushare ? 'tushare-budget' : 'api-budget';
  const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: tushare ? 'Asia/Shanghai' : 'America/New_York', dateStyle: 'short' });
  const cache = new Map();
  const running = new Map();
  let ledgerTail = Promise.resolve();
  let cooldown = 0;

  // 串行记录请求额度，避免并发请求重复读取旧计数；供应商仍有最终限额。
  async function reserve() {
    const previous = ledgerTail;
    let release;
    // 为下一次请求建立等待点，当前存储操作无论成败都释放它。
    ledgerTail = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      const day = dayFormat.format(Date.now());
      const ledger = await orca.storage.get(ledgerKey);
      const count = ledger?.day === day && Number.isSafeInteger(ledger.count) ? ledger.count : 0;
      if (count >= budget) return 'budget';
      await orca.storage.set(ledgerKey, { day, count: count + 1 });
      return null;
    } catch {
      return 'storage';
    } finally {
      release();
    }
  }

  // 只访问对应的官方 HTTPS 端点，Tushare Token 随 POST 正文发送，禁止重定向。
  async function query(apiFunction, params, key) {
    const url = new URL(tushare ? tushareEndpoint : endpoint);
    const options = { redirect: 'error', signal: AbortSignal.timeout(12000) };
    if (tushare) {
      Object.assign(options, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_name: apiFunction, token: key, params, fields: apiFunction.endsWith('_basic') ? directoryFields : hkFields })
      });
    } else {
      url.search = new URLSearchParams({ function: apiFunction, ...params, apikey: key });
    }
    let response;
    try {
      response = await request(url, options);
    } catch {
      return failure('offline');
    }
    if (response.status === 429) return failure('rate_limit');
    if (response.status === 401) return failure('invalid_key');
    if (response.status === 403) return failure(tushare ? 'entitlement' : 'invalid_key');
    if (!response.ok) return failure('provider');
    try {
      const data = await response.json();
      const error = tushare ? tushareError(data) : providerError(data);
      return error ? failure(error === 'no_data' && apiFunction !== 'TIME_SERIES_DAILY' ? 'provider' : error) : { data };
    } catch {
      return failure('provider');
    }
  }

  // 开始一个真实调用；以同一份收盘日线同时满足列表报价、详情和图表，减少额度消耗。
  async function load(apiFunction, params, key, parse, id, ttl) {
    if (Date.now() < cooldown) return failure('rate_limit');
    const limit = await reserve();
    if (limit) return failure(limit);
    const result = await query(apiFunction, params, key);
    if (result.error) {
      if (result.error.code === 'rate_limit') cooldown = Date.now() + 60000;
      return result;
    }
    const data = parse(result.data);
    if (data === null) return failure('provider');
    if (['TIME_SERIES_DAILY','daily','hk_daily'].includes(apiFunction) && data.length === 0) return failure('no_data');
    const value = { data };
    if (cache.size >= 120) cache.delete(cache.keys().next().value);
    cache.set(id, { value, expires: Date.now() + ttl });
    return value;
  }

  // 同一查询合并在途请求；主动刷新跳过缓存，但保留限流和额度控制。
  async function get(apiFunction, params, key, parse, force = false) {
    const id = apiFunction + ':' + Object.values(params).join(':');
    const hit = cache.get(id);
    if (!force && hit?.expires > Date.now()) return hit.value;
    if (running.has(id)) return running.get(id);
    const work = load(apiFunction, params, key, parse, id, apiFunction.endsWith('_basic') ? 86400000 : apiFunction === 'SYMBOL_SEARCH' ? 3600000 : 900000);
    running.set(id, work);
    try {
      return await work;
    } finally {
      if (running.get(id) === work) running.delete(id);
    }
  }

  // 复用同一关键词的 Alpha 请求，保留旧美股结果过滤并允许沪深名称结果。
  async function search(term, key, scope = 'US') {
    // 缓存全部合规市场的结果，防止相同关键词换市场时命中错误缓存。
    const result = await get('SYMBOL_SEARCH', { keywords: term }, key, (data) => parseSearch(data, true));
    if (result.error) return result;
    // 自动范围下的中文查找仅接受沪深，避免返回同名的美股 ADR。
    return { data: result.data.filter((item) => scope === 'CN' ? listing(item.symbol).exchange !== 'US' : listing(item.symbol).exchange === scope) };
  }

  // 官方证券目录仅在需要扩大名称搜索时拉取，短期缓存在 worker 内存。
  function directory(hongKong, key) {
    const api = hongKong ? 'hk_basic' : 'stock_basic';
    // 将请求对应到币种和市场验证，缓存归当前凭据，切换凭据时清空。
    return get(api, { list_status: 'L' }, key, (data) => parseDirectory(data, hongKong));
  }

  // 路由到对应日线，保留美股类别股的规范点号；Tushare 只查询约半年。
  function series(symbol, key, force) {
    const item = listing(symbol);
    if (!item || Boolean(item.tushare) !== tushare) return failure('invalid_input');
    if (tushare) {
      const start_date = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
      const api = item.exchange === 'XHKG' ? 'hk_daily' : 'daily';
      // 只接收与查询代码一致的港股或北交所日线。
      return get(api, { ts_code: item.vendor, start_date }, key, (data) => parseTushare(data, item), force);
    }
    const vendor = item.vendor ?? item.code;
    // 沪深使用 Alpha Vantage 官方后缀，历史美股仍使用原来的代码。
    return get('TIME_SERIES_DAILY', { symbol: vendor, outputsize: 'compact' }, key, (data) => parseSeries(data, vendor), force);
  }

  return { search, directory, series };
}
