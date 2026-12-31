import test from 'node:test';
import assert from 'node:assert/strict';
import { availableRanges, codeSymbol, listing, parseSearch, parseSeries, rangeBars, summarize } from '../src/data.mjs';
import { createOpenFeed } from '../src/open-feed.mjs';
import { createProvider, failure, providerError, tushareError } from '../src/provider.mjs';
import { mountChart } from '../src/chart.mjs';
import activate from '../src/worker.mjs';
import { hkQuoteTime, hkSession, HK_MINUTE } from '../src/hk-session.mjs';
import { marketQuoteTime, marketSession, quoteStatus, snapshotSymbols, tickflowCode, QUOTE_REFRESH } from '../src/market-session.mjs';
import { createTickflow, parseSnapshots, tickflowSecret } from '../src/tickflow.mjs';

const sample = {
  'Meta Data': { '2. Symbol': 'IBM' },
  'Time Series (Daily)': {
    '2026-05-22': { '1. open': '101.1', '2. high': '104', '3. low': '98', '4. close': '103.00', '5. volume': '0' },
    '2026-05-21': { '4. close': '100', '5. volume': '-1' },
    '2026-05-23': { '4. close': '   ' },
    '2026-02-30': { '4. close': '103' }
  }
};

// 生成与官方搜索字段相同的最小记录，以独立验证市场、币种和类型过滤。
function searchRow(symbol, type = 'Equity', region = 'United States', currency = 'USD') {
  return { '1. symbol': symbol, '2. name': symbol, '3. type': type, '4. region': region, '8. currency': currency };
}

// 建立内存版 Orca 存储和面板请求，同一份存储可用于测试刷新和 worker 重启。
function mockOrca(saved = new Map(), secrets = new Map()) {
  const handlers = new Map();
  return {
    saved, secretsMap: secrets,
    storage: {
      // 读取保存的自选或额度。
      async get(key) { return saved.get(key); },
      // 模拟写入私有存储。
      async set(key, value) { saved.set(key, value); }
    },
    secrets: {
      // 仅读取本次测试的虚构凭据。
      async get(key) { return secrets.get(key) ?? null; },
      // 以独立 Map 模拟与普通存储分离的密钥库。
      async set(key, value) { secrets.set(key, value); },
      // 模拟系统凭据删除。
      async delete(key) { secrets.delete(key); }
    },
    panels: {
      // 保存真实 worker 注册的请求处理函数。
      handle(name, handler) { handlers.set(name, handler); }
    },
    // 走与面板相同的请求入口。
    request(name, input) { return handlers.get('desk.' + name)(input); }
  };
}

// 验证日线排序、缺失字段、无效日期与证券不匹配的保护。
test('日线来自独立交易日，保留真实字段且拒绝无效样本', () => {
  const bars = parseSeries(sample, 'IBM');
  assert.deepEqual(bars.map((bar) => bar.date), ['2026-05-21', '2026-05-22']); // 只取记录中的日期比较。
  assert.equal(bars[1].volume, 0);
  assert.equal(bars[0].volume, null);
  assert.equal(summarize(bars).change, 3);
  assert.equal(summarize(bars).previous, 100);
  assert.equal(summarize(bars.slice(-1)).percent, null);
  assert.equal(summarize([]), null);
  assert.deepEqual(parseSeries(sample, 'SPY'), []);
});

// 验证真实点数决定可用区间，短序列不存在补点或重复区间。
test('区间只使用有效的交易日点数', () => {
  // 为区间边界构造 90 个占位点，只验证截取数量。
  const demo = Array.from({length: 90}, (_value, index) => index);
  assert.deepEqual(availableRanges(demo.slice(0, 1)).map((option) => option.id), [0]); // 只比较区间标识。
  assert.deepEqual(availableRanges(demo.slice(0, 5)).map((option) => option.id), [5]); // 恰好五点时避免重复曲线。
  assert.deepEqual(availableRanges([]), []);
  assert.equal(rangeBars(demo, 21).length, 21);
  assert.deepEqual(rangeBars(demo, 0), demo);
});

// 验证仅允许美元美股和 ETF、去重及异常格式区分。
test('搜索过滤证券类别、市场与币种', () => {
  const result = parseSearch({ bestMatches: [
    searchRow('IBM'), searchRow('SPY', 'ETF'), searchRow('SPY', 'ETF'),
    searchRow('CAD', 'Equity', 'Canada', 'CAD'), searchRow('FUND', 'Mutual Fund'), searchRow('<html>'),
    searchRow('EU', 'Equity', 'United States', 'EUR')
  ] });
  assert.deepEqual(result.map((item) => item.symbol), ['IBM', 'SPY']); // 只比较有效证券代码。
  assert.equal(result[1].type, 'ETF');
  assert.deepEqual(parseSearch({ bestMatches: [] }), []);
  assert.equal(parseSearch({}), null);
});

// 验证两条并发同码请求只消耗一次额度，后续强制刷新获得新结果。
test('合并并发请求，复用缓存且刷新走官方固定接口', async () => {
  let calls = 0;
  const host = mockOrca();
  // 核对网络主机、真实接口参数及重定向保护，并返回官方格式的模拟响应。
  const provider = createProvider(host, async (url, options) => {
    calls += 1;
    assert.equal(url.origin + url.pathname, 'https://www.alphavantage.co/query');
    assert.equal(url.searchParams.get('function'), 'TIME_SERIES_DAILY');
    assert.equal(url.searchParams.get('symbol'), 'IBM');
    assert.equal(url.searchParams.get('outputsize'), 'compact');
    assert.equal(url.searchParams.has('entitlement'), false);
    assert.equal(options.redirect, 'error');
    return Response.json(sample);
  });
  const [first, second] = await Promise.all([provider.series('IBM', 'fixture'), provider.series('IBM', 'fixture')]);
  assert.equal(first, second);
  assert.equal(first.data.length, 2);
  assert.equal((await provider.series('IBM', 'fixture')).data.length, 2);
  assert.equal(calls, 1);
  assert.equal((await provider.series('IBM', 'fixture', true)).data.length, 2);
  assert.equal(calls, 2);
  assert.equal(host.saved.get('api-budget').count, 2);
});

// 验证 HTTP 错误及供应商响应正文限流，确保回执永远只给固定提示。
test('限流、访问拒绝和异常数据有独立的安全回执', async () => {
  assert.equal(providerError({ Information: 'Our standard API rate limit is 25 requests per day.' }), 'rate_limit');
  assert.equal(providerError({ 'Error Message': 'the parameter apikey is invalid or missing' }), 'invalid_key');
  assert.equal(providerError({ bestMatches: [] }), null);
  let calls = 0;
  // 供应商返回带原始参数的限流响应，保护代码不得将正文传出。
  const rate = createProvider(mockOrca(), async () => {
    calls += 1;
    return Response.json({ Note: 'API call frequency limit from test-secret-marker' });
  });
  const first = await rate.series('IBM', 'fixture');
  assert.equal(first.error.code, 'rate_limit');
  assert.doesNotMatch(JSON.stringify(first), /test-secret-marker/);
  assert.equal((await rate.search('IBM', 'fixture')).error.code, 'rate_limit');
  assert.equal(calls, 1);
  // 各模拟网络回执独立初始化，避免限流缓存污染下一例。
  const httpRate = createProvider(mockOrca(), async () => new Response(null, { status: 429 }));
  // 测试 HTTP 状态码的鉴权分支。
  const auth = createProvider(mockOrca(), async () => new Response(null, { status: 403 }));
  // 模拟运行时异常中带有 URL 时安全回执仍不会包含它。
  const offline = createProvider(mockOrca(), async () => { throw new Error('fixture-request-address'); });
  // 模拟供应商代理错误导致收到非 JSON 内容。
  const broken = createProvider(mockOrca(), async () => new Response('bad response'));
  assert.equal((await httpRate.search('IBM', 'fixture')).error.code, 'rate_limit');
  assert.equal((await auth.search('IBM', 'fixture')).error.code, 'invalid_key');
  const dropped = await offline.search('IBM', 'fixture');
  assert.equal(dropped.error.code, 'offline');
  assert.doesNotMatch(JSON.stringify(dropped), /fixture-request-address/);
  assert.equal((await broken.series('IBM', 'fixture')).error.code, 'provider');
});

// 预置临界额度后并发请求，检测配额更新是否串行且在 worker 重建后仍生效。
test('每日额度串行扣减并持久化，第 26 次不发出网络请求', async () => {
  const host = mockOrca();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short' }).format(Date.now());
  host.saved.set('api-budget', { day, count: 24 });
  let calls = 0;
  // 新的真实查询只递增一次计数，方便断言在限额外没有网络访问。
  const send = async () => {
    calls += 1;
    return Response.json({ bestMatches: [] });
  };
  const provider = createProvider(host, send);
  const [one, two] = await Promise.all([provider.search('IBM', 'fixture'), provider.search('SPY', 'fixture')]);
  assert.deepEqual(one.data, []);
  assert.equal(two.error.code, 'budget');
  assert.equal((await createProvider(host, send).search('QQQ', 'fixture')).error.code, 'budget');
  assert.equal(calls, 1);
});

// 测试日线未返回时不给出合成价格或其他证券的数据。
test('没有有效日线时报告缺失', async () => {
  // 返回其他证券的合法结构以模拟供应商错配。
  const provider = createProvider(mockOrca(), async () => Response.json(sample));
  assert.equal((await provider.series('SPY', 'fixture')).error.code, 'no_data');
});

// 用与面板一致的图表事件入口验证方向键及 Home/End 的边界。
test('图表键盘读取真实记录，短序列与边界可交互', (context) => {
  const events = new Map();
  const canvas = {
    clientWidth: 0,
    // 将重绘禁用，仅测日期、报价和键盘播报，不需要窗口。
    getContext() { return null; },
    // 捕获图表真实注册的事件处理器。
    addEventListener(name, handler) { events.set(name, handler); }
  };
  const oldObserver = globalThis.ResizeObserver;
  const oldOrca = globalThis.orca;
  globalThis.ResizeObserver = class {
    // 无布局的测试中只注册观察目标，无需派发重绘。
    observe() {}
  };
  globalThis.orca = {
    // 模拟 Orca 主题订阅，不派发主题变化。
    on() {}
  };
  // 恢复测试进程全局对象，避免影响其他测试。
  context.after(() => {
    globalThis.ResizeObserver = oldObserver;
    globalThis.orca = oldOrca;
  });
  const date = {};
  const price = {};
  const announcement = {};
  const chart = mountChart(canvas, date, price, announcement, String);
  // 派发合成键盘事件，并确认图表会阻止本键滚动面板。
  function key(value) {
    let prevented = false;
    // 将取消默认动作记录为断言。
    events.get('keydown')({ key: value, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
  }
  chart.setBars(parseSeries(sample, 'IBM'), 'HKD');
  assert.equal(date.textContent, '2026-05-22');
  key('ArrowLeft');
  assert.equal(date.textContent, '2026-05-21');
  assert.match(announcement.textContent, /HKD 100/);
  key('ArrowLeft');
  assert.equal(date.textContent, '2026-05-21');
  key('End');
  assert.equal(price.textContent, 'HKD 103');
  key('Home');
  assert.equal(price.textContent, 'HKD 100');
  key('Escape');
  assert.equal(price.textContent, 'HKD 103');
});


// 检查重名市场、前导零和官方供应商后缀，兼容原版裸美股代码。
test('交易所和代码共同确定身份、币种和当地日期标签', () => {
  const pairs = [
    ['XSHG', '600104', '600104.SHH', 'CNY', '北京时间'],
    ['XSHE', '000002', '000002.SHZ', 'CNY', '北京时间'],
    ['XHKG', '0700', '00700.HK', 'HKD', '香港时间'],
    ['BJSE', '920163', '920163.BJ', 'CNY', '北京时间']
  ];
  for (const [exchange, code, vendor, currency, local] of pairs) {
    const item = listing(codeSymbol(exchange, code));
    assert.deepEqual([item.vendor, item.currency, item.local], [vendor, currency, local]);
  }
  assert.equal(codeSymbol('XHKG', '0700'), 'XHKG:00700');
  assert.equal(codeSymbol('XHKG', '00002'), 'XHKG:00002');
  assert.equal(codeSymbol('XSHE', '000002'), 'XSHE:000002');
  assert.equal(codeSymbol('XHKG', '80700'), null);
  assert.equal(codeSymbol('XHKG', '09400'), null);
  assert.equal(codeSymbol('XHKG', '09988'), 'XHKG:09988');
  assert.equal(codeSymbol('XSHG', '000001'), null);
  assert.equal(listing('BRK.B').currency, 'USD');
});

// 在真实 worker 路由中验证沪深、港股与北交所的点查、去重、日期和双密钥隔离。
test('按代码添加复用日线并保留已有个人美股自选', async (context) => {
  const requests = [];
  // 使用官方协议形状构造独立模拟，不把测试数据混入个人行情。
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.hostname === 'free-api.tickflow.org') return new Response('', { status: 404 });
    if (url.hostname === 'www.alphavantage.co') {
      const symbol = url.searchParams.get('symbol');
      assert.match(symbol, /^(600104\.SHH|000002\.SHZ)$/);
      requests.push(symbol);
      assert.equal(url.searchParams.get('outputsize'), 'compact');
      return Response.json({ ...sample, 'Meta Data': { '2. Symbol': symbol } });
    }
    assert.equal(url.origin, 'https://api.tushare.pro');
    assert.equal(options.method, 'POST');
    assert.equal(url.search, '');
    const { api_name, params } = JSON.parse(options.body);
    const code = params.ts_code;
    assert.equal(api_name, code.endsWith('.HK') ? 'hk_daily' : 'daily');
    assert.match(params.start_date, /^\d{8}$/);
    requests.push(code);
    return Response.json({ code: 0, data: {
      fields: ['close', 'vol', 'trade_date', 'ts_code', 'pre_close'],
      items: [
        [52, 150, '20260603', code, 50], [51, 0, '20260602', code, 49], [99, 4, '20260701', '00000.HK', 52],
        [99, 4, '20260603', code, 52], [99, 4, '20260230', code, 52]
      ]
    } });
  });
  const host = mockOrca(new Map([['watch-market', [{ symbol: 'IBM', name: 'IBM', type: '股票' }]]]),
    new Map([['alpha-vantage-key', 'test-alpha-fixture']]));
  activate(host);
  assert.equal((await host.request('series', { symbol: 'XHKG:00005' })).error.code, 'no_data');
  host.secretsMap.set('tushare-token', 'test-tushare-fixture');
  const cases = [
    ['XSHG', '600104', '600104.SHH'], ['XSHE', '000002', '000002.SHZ'],
    ['XHKG', '0700', '00700.HK'], ['BJSE', '920163', '920163.BJ']
  ];
  for (const [exchange, term, vendor] of cases) {
    const before = requests.length;
    const hit = (await host.request('search', { exchange, term, mode: 'market' })).data[0];
    assert.equal(hit.symbol, codeSymbol(exchange, term));
    assert.equal(requests.length, before);
    const next = await host.request('watch', { item: hit, symbol: hit.symbol, mode: 'market', action: 'add' });
    assert.equal(next.watch[0].symbol, 'IBM');
    assert.equal(next.watch.at(-1).symbol, hit.symbol);
    const data = (await host.request('series', { symbol: hit.symbol, mode: 'market' })).data;
    assert.deepEqual(requests.slice(before), [vendor]);
    const quote = summarize(data);
    if (exchange === 'XHKG' || exchange === 'BJSE') {
      assert.equal(data.length, 2);
      assert.equal(quote.date, '2026-06-03');
      assert.equal(quote.previous, 50);
      assert.equal(quote.volume, exchange === 'BJSE' ? 15000 : 150);
    } else {
      assert.equal(quote.date, '2026-05-22');
    }
  }
  assert.equal((await host.request('state')).watch.length, 5);
  assert.equal(host.secretsMap.get('tushare-token'), 'test-tushare-fixture');
  assert.equal(host.secretsMap.get('alpha-vantage-key'), 'test-alpha-fixture');
});

// 验证台积电别名离线直达同一 ADR，台湾本股与同号港股仍各按自己的市场规则处理。
test('台积电中英文和美股代码唯一命中 TSM，保留台湾与港股边界', async () => {
  const host = mockOrca(new Map([['watch-market', [{ symbol: 'TSM', name: 'Taiwan Semiconductor', type: '股票' }]]]));
  const open = {
    // 确认查询不会触发不可用目录，避免短写被当成新代码或出现重复结果。
    async search() { assert.fail('已核验的标的应直接从本地目录返回'); }
  };
  activate(host, open);
  for (const term of ['台积电', '台積電', '臺積電', '臺灣積體電路製造股份有限公司', 'TSMC', 'TSM', 'tsm.us', 'ＴＳＭ．ＵＳ',
    'Taiwan Semiconductor Manufacturing Company Limited', 'Taiwan Semiconductor Manufacturing Co., Ltd. ADR']) {
    const result = await host.request('search', { term });
    assert.deepEqual(result.data, [{ symbol: 'TSM', name: '台积电', type: 'ADR', venue: 'NYSE', verified: false }], term);
    assert.match(result.notice, /纽约证券交易所.*USD/);
  }
  assert.deepEqual((await host.request('search', { term: '2330.TW' })).data, []);
  assert.match((await host.request('search', { term: '2330.tw' })).notice, /台股.*暂未覆盖/);
  const bare = await host.request('search', { term: '2330' });
  assert.equal(bare.data[0].symbol, 'XHKG:02330');
  assert.match(bare.notice, /港股.*台股.*暂未覆盖/);
  for (const term of ['2330.HK', '02330']) {
    assert.equal((await host.request('search', { term })).data[0].symbol, 'XHKG:02330');
  }
  assert.equal(listing('TSM').currency, 'USD');
  assert.equal(tickflowCode('TSM'), 'TSM.US');
});

// Tushare 权限、频控以及两套服务的额度独立，固定回执不带供应商原文。
test('Tushare 读取失败与限流隔离', async () => {
  assert.equal(tushareError({ code: 40203, msg: '没有接口权限' }), 'entitlement');
  assert.equal(tushareError({ code: 40203, msg: '接口每分钟最多请求 50 次' }), 'rate_limit');
  assert.equal(tushareError({ code: 40101 }), 'invalid_key');
  const host = mockOrca();
  // 港股模拟频控；另一个来源沿用独立缓存及冷却。
  const secondary = createProvider(host, async () => Response.json({ code: 40203, msg: '请求频率 fixture-marker' }), true);
  // 沪市返回真实格式的模拟收盘日线。
  const primary = createProvider(host, async () => Response.json({ ...sample, 'Meta Data': { '2. Symbol': '600104.SHH' } }));
  const failed = await secondary.series('XHKG:00700', 'test-credential');
  assert.equal(failed.error.code, 'rate_limit');
  assert.doesNotMatch(JSON.stringify(failed), /fixture-marker/);
  assert.equal((await secondary.series('BJSE:920163', 'test-credential')).error.code, 'rate_limit');
  assert.equal((await primary.series('XSHG:600104', 'test-credential')).data.length, 2);
  assert.equal(host.saved.get('api-budget').count, 1);
  assert.equal(host.saved.get('tushare-budget').count, 1);
});

// 官方目录扩大搜索通过模拟账户验证，明确区分目录权限、港元柜台和行情权限。
test('授权目录按需缓存、筛币种且搜索不请求日线', async (context) => {
  const seen = [];
  // 模拟官方目录行及港股多币种，并明确日线接口没有权限。
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { api_name } = JSON.parse(options.body);
    seen.push(api_name);
    if (api_name === 'hk_daily') return Response.json({ code: 40203, msg: '没有接口权限' });
    const hk = api_name === 'hk_basic';
    return Response.json({ code: 0, data: { fields: ['ts_code','name','fullname','curr_type'], items: hk
      ? [['00388.HK','香港交易所','香港交易及結算所有限公司','HKD'], ['00389.HK','香港交易所','香港交易及結算所有限公司','USD']]
      : [['600000.SH','浦发银行','上海浦东发展银行股份有限公司','CNY']] } });
  });
  const host = mockOrca();
  host.secretsMap.set('tushare-token', 'test-fixture');
  // 保证测试只验证模拟的授权目录，不访问公开搜索。
  activate(host, { search: async () => ({ data: [] }), series: async () => failure('market_unavailable') });
  const hi = await host.request('search', { term: '香港交易及結算所有限公司', exchange: 'XHKG', mode: 'market' });
  const lo = await host.request('search', { term: '香港交易所', exchange: 'XHKG', mode: 'market' });
  const mainland = await host.request('search', { term: '上海浦东发展银行股份有限公司', exchange: 'XSHG', mode: 'market' });
  assert.deepEqual(hi.data, lo.data);
  assert.equal(lo.data.length, 1);
  assert.equal(lo.data[0].symbol, 'XHKG:00388');
  assert.equal(mainland.data[0].symbol, 'XSHG:600000');
  assert.deepEqual(new Set(seen), new Set(['hk_basic','stock_basic']));
  assert.equal(seen.length, 2);
  const [item] = hi.data;
  await host.request('watch', { action: 'add', item, symbol: item.symbol, mode: 'market' });
  assert.equal((await host.request('series', { mode: 'market', symbol: item.symbol })).error.code, 'entitlement');
  const saved = await host.request('state');
  assert.equal(saved.watch.at(-1).symbol, item.symbol);
});


// 授权 Alpha Vantage 的名称结果按交易所过滤，美股分类股仍走原搜索。
test('Alpha 关键词搜索复用回执并区分沪深和美股', async () => {
  let calls = 0;
  // 模拟同一次关键词查询得到不同市场及同名海外证券。
  const provider = createProvider(mockOrca(), async () => {
    calls += 1;
    return Response.json({ bestMatches: [
      searchRow('600036.SHH', 'Equity', 'China - Shanghai', 'CNY'),
      searchRow('000001.SHZ', 'Equity', 'China', 'CNY'),
      searchRow('BRK.B'), searchRow('600036.SHH', 'Equity', 'United Kingdom', 'GBP')
    ] });
  });
  assert.equal((await provider.search('comp', 'test-fixture', 'XSHG')).data[0].symbol, 'XSHG:600036');
  assert.equal((await provider.search('comp', 'test-fixture', 'XSHE')).data[0].symbol, 'XSHE:000001');
  assert.equal((await provider.search('comp', 'test-fixture')).data[0].symbol, 'BRK.B');
  assert.equal(calls, 1);
});


// 覆盖首次免密启动、自动搜索、真实自选、断网重开与未覆盖市场提示。
test('免密加载真实来源并在断网时标记持久化旧数据', async () => {
  const host = mockOrca();
  let network = true;
  let reads = 0;
  // 用公开来源的协议字段模拟连接及断网，不消费真实接口额度。
  const open = createOpenFeed(async (url) => {
    reads += 1;
    if (!network) throw Error('offline');
    if (url.pathname.includes('/search')) return Response.json({ results: [{ dataset:'stocks/us', ticker:'AAPL', name:'Apple Inc.' }] });
    return Response.json({ bars: [
      { symbol:'AAPL', timestamp:'2026-12-30T05:00:00Z', close:100, volume:500 },
      { symbol:'WRONG', timestamp:'2026-12-31T05:00:00Z', close:200 },
      { symbol:'AAPL', timestamp:'2026-12-31T05:00:00Z', close:999, is_gap:true }
    ] });
  }, async (_kind) => ({ data: [] })); // 隔离 BaoStock，避免测试使用真实网络。
  activate(host, open);
  assert.equal((await host.request('state')).watch[0].symbol, 'XSHG:600519');
  const quote = await host.request('series', { symbol:'AAPL' });
  assert.equal(quote.source, 'Market History');
  assert.equal(quote.data.at(-1).date, '2026-12-30');
  assert.equal(quote.data.length, 1);
  assert.deepEqual(await host.request('series', { symbol:'AAPL' }), quote);
  assert.equal(reads, 1);
  const same = await host.request('search', { term:'中国平安' });
  assert.deepEqual(same.data.map((item) => item.symbol), ['XSHG:601318','XHKG:02318']); // 两地分别可选。
  const ticker = await host.request('search', { term:'700' });
  assert.equal(ticker.data[0].symbol, 'XHKG:00700');
  assert.equal((await host.request('series', { symbol:'BJSE:920163' })).error.code, 'market_unavailable');
  network = false;
  const restarted = mockOrca(host.saved, host.secretsMap);
  activate(restarted, open);
  const stale = await restarted.request('series', { symbol:'AAPL', refresh:true });
  assert.equal(stale.stale, true);
  assert.equal(stale.error.code, 'offline');
  assert.deepEqual(stale.data, quote.data);
  assert.equal(stale.source, quote.source);
  assert.equal((await restarted.request('series', { symbol:'SPY' })).data, undefined);
});

// 按名称点查沪深并校验停牌行不进入收盘图，保护前导零和币种归属。
test('BaoStock 只显示实际交易行，证券名称前导零完整', async () => {
  // 模拟 BaoStock 已解包的匿名回执，一个停牌日和一个交易日。
  const feed = createOpenFeed(undefined, async (kind, args) => {
    if (kind === 'search') return { data: [['sz.000002','万科A','','','1','1']] };
    assert.equal(args[0], 'sz.000002');
    return { data: [
      ['2026-12-30','sz.000002','3','4','2','3','500','2','1'],
      ['2026-12-31','sz.000002','3','3','3','3','0','3','0']
    ] };
  });
  assert.equal((await feed.search('万科', true)).data[0].symbol, 'XSHE:000002');
  const reply = await feed.series('XSHE:000002');
  assert.equal(reply.source, 'BaoStock');
  assert.equal(reply.data.length, 1);
  assert.equal(reply.data[0].date, '2026-12-30');
});

// 港股免密请求使用原生五位代码；坏时间或坏价格不会生成伪造的历史点。
test('港股免密日线绑定实际代码、日期和来源', async () => {
  // 拦截官方 TickFlow API 请求，使用合成价格并验证禁止重定向。
  const request = async (url, init) => {
    assert.equal(url.origin + url.pathname, 'https://free-api.tickflow.org/v1/klines');
    assert.equal(url.searchParams.get('symbol'), '00700.HK');
    assert.equal(url.searchParams.get('period'), '1d');
    assert.equal(url.searchParams.get('count'), '100');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    return Response.json({ data: {
      timestamp: [Date.parse('2026-05-21T16:00:00Z'), Date.parse('2026-05-20T16:00:00Z'), 0],
      close: [12, 0, 10], open: [11, 8, 9], high: [14, 12, 11], low: [10, 7, 8], volume: [0, 10, 9]
    } });
  };
  const quote = await createOpenFeed(request).series('XHKG:00700');
  assert.equal(quote.source, 'TickFlow 日线');
  assert.deepEqual(quote.data, [{ date: '2026-05-22', close: 12, open: 11, high: 14, low: 10, volume: 0, previous: null }]);
});

// 同一 worker 遵守免费日线的供应商退避窗口，换代码也不会立即触发下一次请求。
test('港股免密日线按 Retry-After 退避', async () => {
  let calls = 0;
  // 模拟供应商限流，记录发送请求的次数。
  const request = async () => {
    calls++;
    return new Response('', { status: 429, headers: { 'Retry-After': '720' } });
  };
  const feed = createOpenFeed(request);
  assert.equal((await feed.series('XHKG:00700')).error.code, 'rate_limit');
  assert.equal((await feed.series('XHKG:01810')).error.code, 'rate_limit');
  assert.equal(calls, 1);
});

// 首次安装和自备钥匙只涉及此插件的加密存储；回执不包含密钥或请求异常。
test('凭据设置从免密到自备授权并可单独移除', async () => {
  const host = mockOrca();
  activate(host, {}, {});
  const key = 'tickflow-api-key';
  const value = 'fixture-user-key';
  assert.deepEqual(await host.request('credentialStatus', { key }), { configured: false });
  assert.equal((await host.request('credentialWrite', { key: 'disallowed', action: 'save', value })).error.code, 'invalid_input');
  assert.equal((await host.request('credentialWrite', { key, action: 'save', value: 'bad\nvalue' })).error.code, 'invalid_input');
  assert.deepEqual(await host.request('credentialWrite', { key, action: 'save', value }), { configured: true });
  assert.deepEqual(await host.request('credentialStatus', { key }), { configured: true });
  assert.equal(host.secretsMap.get(key), value);
  assert.equal(host.saved.size, 0);
  assert.deepEqual(await host.request('credentialWrite', { key, action: 'remove' }), { configured: false });
  assert.equal(host.secretsMap.has(key), false);
});

const sampleHkSymbols = ['XHKG:00700', 'XHKG:01810'];

// 将测试中的香港交易墙钟时间转换为稳定的 UTC 毫秒。
function hkTime(day, time) {
  return Date.parse(day + 'T' + time + '+08:00');
}

// 生成跟文档一致的模拟港股回执，故意使用与请求不同的顺序。
function hkPayload(timestamp) {
  return { data: [
    { symbol: '01810.HK', region: 'HK', last_price: 24, prev_close: 20, timestamp, volume: 0 },
    { symbol: '00700.HK', region: 'HK', last_price: 350, prev_close: 355, timestamp, session: 'closed' }
  ] };
}

// 验证反序回执、代码与市场、合法时间及昨收缺失处理。
test('TickFlow 精确绑定港股代码并保留供应商时间和真实零成交量', () => {
  const now = hkTime('2026-12-31', '15:30:00');
  const timestamp = hkTime('2026-12-31', '12:08:28');
  const body = hkPayload(timestamp);
  const entries = parseSnapshots(body, now, sampleHkSymbols);
  assert.equal(entries['XHKG:00700'].close, 350);
  assert.equal(entries['XHKG:00700'].change, -5);
  assert.equal(entries['XHKG:01810'].previous, 20);
  assert.equal(entries['XHKG:01810'].percent, 20);
  assert.equal(entries['XHKG:01810'].volume, 0);
  assert.equal(entries['XHKG:01810'].session, null);
  assert.equal(hkQuoteTime(entries['XHKG:00700'].timestamp), '2026-12-31 12:08:28');
  const [xiaomi, tencent] = body.data;
  assert.deepEqual(parseSnapshots({ data: [xiaomi, { ...xiaomi }, { ...tencent, region: 'US' }] }, now, sampleHkSymbols), {});
  assert.deepEqual(parseSnapshots({ data: [{ ...tencent, timestamp: now + 2 * HK_MINUTE }] }, now, sampleHkSymbols), {});
  assert.deepEqual(parseSnapshots({ data: [{ ...tencent, timestamp: 1798690108 }] }, now, sampleHkSymbols), {});
  assert.equal(parseSnapshots({ data: [{ ...tencent, prev_close: 0 }] }, now, sampleHkSymbols)['XHKG:00700'].change, null);
});

// 验证交易日历使用香港本地日期，半日市午后收市，缺少供应商状态就显示最近快照。
test('港股快照正确区分午休、收盘、延迟、休市和未知日历年份', () => {
  const regular = '2027-01-04';
  const half = '2026-12-31';
  assert.equal(hkSession(hkTime('2027-01-01', '10:00:00')).phase, 'closed');
  assert.equal(hkSession(hkTime('2027-01-02', '10:00:00')).expected, half);
  assert.equal(hkSession(hkTime('2027-02-05', '13:00:00')).phase, 'closed');
  assert.equal(hkSession(hkTime('2027-02-08', '10:00:00')).expected, '2027-02-05');
  assert.equal(hkSession(hkTime(half, '12:04:00')).phase, 'auction');
  assert.equal(hkSession(hkTime(half, '12:10:00')).phase, 'closed');
  assert.equal(hkSession(hkTime(half, '14:00:00')).finalAt, hkTime(half, '12:11:00'));
  assert.equal(hkSession(hkTime(regular, '12:30:00')).phase, 'lunch');
  assert.equal(hkSession(hkTime(regular, '13:00:00')).phase, 'regular');
  assert.equal(hkSession(hkTime('2028-01-03', '10:00:00')).phase, 'unknown');
  const timestamp = hkTime(half, '12:08:28');
  assert.equal(quoteStatus({ timestamp, session: 'closed' }, 'HK', hkTime(half, '15:40:00')), '已收市 · 收盘快照');
  assert.equal(quoteStatus({ timestamp }, 'HK', hkTime(half, '15:40:00')), '已收市 · 最近快照');
  assert.equal(quoteStatus({ timestamp }, 'HK', hkTime(regular, '09:50:00')), '旧数据 · 最近快照');
  const morning = hkTime(regular, '10:00:00');
  assert.equal(quoteStatus({ timestamp: morning }, 'HK', hkTime(regular, '10:00:50')), '交易时段 · 近期快照');
  assert.equal(quoteStatus({ timestamp: morning }, 'HK', hkTime(regular, '10:01:01')), '交易时段 · 快照时间较早');
  assert.equal(quoteStatus({ timestamp: morning }, 'HK', hkTime(regular, '12:35:00')), '午休 · 最近快照');
});

// 验证正常入口同时加载两只并避开存量 ETF 缓存，429 和断网都保留隔离报价。
test('TickFlow 批量、限流跨重载、断网缓存及旧 ETF 优先级', async () => {
  const tencent = 'XHKG:00700';
  const xiaomi = 'XHKG:01810';
  let now = hkTime('2027-01-04', '09:40:00');
  const old = { kind: 'reference', data: [{ date: '2026-12-30', close: 999 }], until: now + 60 * HK_MINUTE };
  // 使用真实自选存储键模拟两只股已加入。
  const host = mockOrca(new Map([['last-market-quotes', { [tencent]: old }],
    ['watch-market', sampleHkSymbols.map((symbol) => ({ symbol }))]]),
    new Map([[tickflowSecret, 'fixture'], ['tushare-token', 'existing-fixture']]));
  let calls = 0;
  let network = 'ok';
  // 固定测试时钟用于验证不同刷新路径和重载后的退避起点。
  const clock = () => now;
  // 用协议回执模拟网络，校验地址、跳转策略和发送方式，并且不消费真实额度。
  const fetcher = async (url, options) => {
    calls += 1;
    assert.equal(url, 'https://api.tickflow.org/v1/quotes?symbols=00700.HK,01810.HK');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers['x-api-key'], 'fixture');
    if (network === '429') return new Response('', { status: 429, headers: { 'Retry-After': '1200' } });
    if (network === 'offline') throw Error('fixture network failure');
    return Response.json(hkPayload(now - 1000));
  };
  // 若快照路径误用旧来源则抛出测试异常，真实入口应直接返回快照。
  const open = { async series() { throw Error('unexpected fallback'); } };
  activate(host, open, createTickflow(host, fetcher, clock));
  const [pair, single] = await Promise.all([
    host.request('snapshots', { symbols: [tencent, xiaomi], mode: 'open' }),
    host.request('series', { symbol: xiaomi, refresh: true })
  ]);
  assert.equal(pair.entries[tencent].snapshot.close, 350);
  assert.equal(single.snapshot.close, 24);
  assert.equal(host.saved.get('last-market-quotes')[tencent], old);
  assert.equal(calls, 1);
  assert.equal((await host.request('snapshots', { symbols: ['::'], mode: 'manual' })).error.code, 'invalid_input');
  await host.request('snapshots', { symbols: [tencent], mode: 'auto' });
  assert.equal(calls, 1);
  now += 5 * HK_MINUTE;
  network = '429';
  const limited = await host.request('series', { symbol: tencent, refresh: true });
  assert.equal(limited.stale, true);
  assert.equal(limited.error.code, 'rate_limit');
  assert.equal(limited.snapshot.timestamp, pair.entries[tencent].snapshot.timestamp);
  assert.equal(calls, 2);
  const restarted = mockOrca(host.saved, host.secretsMap);
  activate(restarted, open, createTickflow(restarted, fetcher, clock));
  now += 19 * HK_MINUTE;
  assert.equal((await restarted.request('series', { symbol: xiaomi, refresh: true })).error.code, 'rate_limit');
  assert.equal(calls, 2);
  now += HK_MINUTE;
  network = 'offline';
  const offline = await restarted.request('series', { symbol: xiaomi, refresh: true });
  assert.equal(offline.error.code, 'offline');
  assert.equal(offline.snapshot.timestamp, limited.snapshot.timestamp);
  assert.equal(offline.stale, true);
  assert.equal(calls, 3);
  assert.equal(host.secretsMap.get('tushare-token'), 'existing-fixture');
});

// 检查半日市与普通交易日均只补查一份收市快照，午休与休市自动请求不会消费额度。
test('TickFlow 自动刷新遵守半日市、午休、收市补查和休市', async () => {
  const host = mockOrca(new Map(), new Map([[tickflowSecret, 'fixture']]));
  let now = hkTime('2026-12-31', '11:55:00');
  let calls = 0;
  // 模拟批量回执和当前交易时钟，不与 TickFlow 建立真实连接。
  const feed = createTickflow(host, async () => {
    calls += 1;
    return Response.json(hkPayload(now));
  }, () => now); // 同一固定时间用于控制刷新与验证原始报时。
  await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(calls, 1);
  now = hkTime('2026-12-31', '12:11:01');
  await feed.batch(sampleHkSymbols, 'auto');
  now = hkTime('2026-12-31', '14:00:00');
  await feed.batch(sampleHkSymbols, 'auto');
  now = hkTime('2027-01-01', '10:00:00');
  await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(calls, 2);
  now = hkTime('2027-01-04', '12:15:00');
  await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(calls, 2);
  now = hkTime('2027-01-04', '13:01:00');
  await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(calls, 3);
  now = hkTime('2027-01-04', '16:11:01');
  await feed.batch(sampleHkSymbols, 'auto');
  now = hkTime('2027-01-04', '17:11:01');
  await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(calls, 4);
});

// 模拟供应商仅更新一只以及另一只回报时间倒退，确保每只股票独立保留最后有效记录。
test('TickFlow 回执缺行或倒退时只标记受影响的证券', async () => {
  const host = mockOrca(new Map(), new Map([[tickflowSecret, 'fixture']]));
  let now = hkTime('2027-01-04', '10:00:00');
  let body = hkPayload(now);
  // 回执内容与时钟可分别调整，模拟请求成功但个别证券未更新。
  const feed = createTickflow(host, async () => Response.json(body), () => now);
  const { entries: initial } = await feed.batch(sampleHkSymbols, 'open');
  now += 5 * HK_MINUTE;
  const [xiaomi] = hkPayload(now).data;
  body = { data: [xiaomi] };
  const { entries: partial } = await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(partial['XHKG:00700'].stale, true);
  assert.equal(partial['XHKG:00700'].snapshot.timestamp, initial['XHKG:00700'].snapshot.timestamp);
  assert.equal(partial['XHKG:01810'].snapshot.timestamp, now);
  assert.equal(partial['XHKG:01810'].stale, undefined);
  now += 5 * HK_MINUTE;
  body = hkPayload(now - 20 * HK_MINUTE);
  const { entries: ancient } = await feed.batch(sampleHkSymbols, 'auto');
  assert.equal(ancient['XHKG:01810'].stale, true);
  assert.equal(ancient['XHKG:01810'].snapshot.timestamp, partial['XHKG:01810'].snapshot.timestamp);
});

// 验证聚合沪深与港股的自选来源及公平轮转，手动与多面板仍共用滚动一分钟额度。
test('沪港同盘每批最多五只，美股休市不发出，共享限流跨重载且公平轮转', async () => {
  const watch = ['XSHG:600519', 'XHKG:09988', 'XHKG:00005', 'AAPL', 'XHKG:00388',
    'XHKG:00001', 'XHKG:01810', 'XHKG:00700'];
  const items = watch.map((symbol) => ({ symbol })); // 用现有自选数据结构保留真实顺序。
  assert.deepEqual(snapshotSymbols(items), watch);
  const start = hkTime('2027-01-04', '09:45:00');
  let now = start;
  const starts = [];
  const host = mockOrca(new Map([['watch-market', items]]), new Map([[tickflowSecret, 'fixture']]));
  // 用假时钟生成外发记录，只返回模拟行情，不消费真实额度。
  const fetcher = async (url) => {
    starts.push({ now, url });
    return Response.json(hkPayload(now));
  };
  // 让旧来源调用暴露在此测试中，自动轮询不应触发它。
  const legacy = { async series() { assert.fail('意外请求日线'); } };
  const clock = () => now; // 供两次 worker 激活使用同一假时钟。
  activate(host, legacy, createTickflow(host, fetcher, clock));
  let currentHost = host;
  for (let second = 0; second <= 90; second += 1) {
    now = start + second * 1000;
    const [result] = await Promise.all([
      currentHost.request('snapshots', { mode: 'auto', focus: 'XHKG:00700' }),
      currentHost.request('snapshots', { mode: 'auto', focus: 'XHKG:00700' }),
      currentHost.request('series', { symbol: 'XHKG:00700', refresh: true })
    ]);
    assert.deepEqual(Object.keys(result.entries), watch);
    if (second === 57) {
      currentHost = mockOrca(host.saved, host.secretsMap);
      activate(currentHost, legacy, createTickflow(currentHost, fetcher, clock));
    }
  }
  assert.deepEqual(starts.map(({ now: started }) => started - start),
    [0, 10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000]); // 请求起点必须符合十秒节拍。
  const traded = new Set();
  for (const { now: started, url } of starts) {
    const codes = new URL(url).searchParams.get('symbols').split(',');
    assert.equal(codes[0], '00700.HK');
    assert.equal(codes.length, 5);
    assert(!codes.includes('AAPL.US'));
    for (const code of codes) traded.add(code);
    assert(starts.filter(({ now: time }) => time > started - HK_MINUTE && time <= started).length <= 6); // 任意连续一分钟的窗口都要合规。
  }
  assert.equal(traded.size, 7);
  assert(traded.has('600519.SH'));
});

// 用真实面板模块与 Worker 桥跑假时钟，覆盖定时器、网络回执、共享缓存和界面渲染。
// 验证实际面板的涨跌语义、五项统计和排序经过快照刷新后仍一致。
test('面板同步五项统计和涨跌语义，自动更新不中断拖动及键盘排序', async (t) => {
  const start = hkTime('2027-01-04', '10:00:00');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: start });
  const calls = [];
  const watch = [
    { symbol: 'XHKG:00700', name: '腾讯控股', type: '股票' },
    { symbol: 'XHKG:01810', name: '小米集团', type: '股票' },
    { symbol: 'XHKG:09988', name: '代码待核验', type: '股票' },
    { symbol: 'XSHE:002714', name: '牧原股份', type: '股票' }
  ];
  const host = mockOrca(new Map([['watch-market', watch]]), new Map([[tickflowSecret, 'fixture']]));
  let daily = 0;
  // 模拟一个独立市场的日线服务，调用次数用于确认不会加入 TickFlow 自动批次。
  const legacy = { async series() { daily += 1; return { data: [{ date: '2027-01-04', close: 28 }] }; } };
  // 每次模拟行情都有新时间及价格，确保面板真实消费了新回执而非重复渲染旧值。
  const feed = createTickflow(host, async (url) => {
    const delta = (Date.now() - start) / QUOTE_REFRESH;
    calls.push({ time: Date.now() - start, url });
    const body = hkPayload(Date.now());
    body.data[0].prev_close = null;
    body.data[1].last_price += delta;
    body.data[1].high = 355 + delta;
    body.data[1].delayed = true;
    body.data.push({ symbol: '09988.HK', region: 'HK', last_price: 81 + delta, prev_close: 80, open: 80, high: 81 + delta, low: 79, volume: 20000, timestamp: Date.now() },
      { symbol: '002714.SZ', region: 'CN', last_price: 41 + delta, prev_close: 41, high: 41 + delta, timestamp: Date.now() });
    return Response.json(body);
  });
  activate(host, legacy, feed, {
    // 面板价量和排序测试使用离线模拟目录；本例不会启动真实数据源请求。
    async start() { return { official: true, state: 'ready' }; }
  }, {
    // 验证已有面板逻辑时也隔离新增的港股后台目录。
    async start() { return { official: true, state: 'ready' }; }
  });

  // 仅实现正式面板在本例使用的原生元素接口，断言落在面板真实写入的文本和控件。
  class PanelElement extends EventTarget {
    // 初始化测试控件的自选标识、子节点和滚动位置。
    constructor(tag) { super(); this.tag = tag; this.dataset = {}; this.children = []; this.scrollTop = 0; }
    // 添加子元素并支持文档片段。
    append(...children) {
      for (const child of children) child.parentElement = this;
      this.children.push(...children);
    }
    // 用最新渲染结果替换子元素。
    replaceChildren(fragment) { this.children = []; this.append(...fragment.children); }
    // 仅核对模拟焦点是否仍在原控件的祖先列表。
    contains(element) {
      for (let child = element; child; child = child.parentElement) if (child === this) return true;
      return false;
    }
    // 根据手柄的类名识别开始排序的按钮。
    closest() { return this.className?.split(' ').includes('reorder') ? this : null; }
    // 在当前列表内寻找按钮，用于验证重绘后保留手柄焦点。
    querySelectorAll(tag) {
      const found = [];
      for (const child of this.children) {
        if (child.tag === tag) found.push(child);
        found.push(...child.querySelectorAll(tag));
      }
      return found;
    }
    // 用等高虚拟行模拟拖动中线和靠近可见边缘时的自动滚动。
    getBoundingClientRect() {
      if (!this.parentElement) return { top: 0, bottom: 120 };
      const top = this.parentElement.children.indexOf(this) * 40 - this.parentElement.scrollTop;
      return { top, bottom: top + 40 };
    }
    // 保存模拟焦点；测试不触发浏览器默认的点击与滚动。
    focus() { fakeDocument.activeElement = this; }
    // 记录指针捕获，放下或取消时可验证已清理。
    setPointerCapture(id) { this.captured = id; }
    // 查询该指针是否仍被当前手柄捕获。
    hasPointerCapture(id) { return this.captured === id; }
    // 释放模拟指针。
    releasePointerCapture() { this.captured = undefined; }
    // 记录键盘目标在浏览器中会被滚进视野。
    scrollIntoView() { this.scrollRequested = true; }
    // 测试只验证文本和回执，ARIA 属性自身无需模拟。
    setAttribute() {}
    // 不分配真实 Canvas；价格渲染照常执行。
    getContext() { return null; }
  }
  const elements = new Map();
  const fakeDocument = Object.assign(new EventTarget(), {
    hidden: false, body: new PanelElement(), documentElement: { clientHeight: 120 },
    // 用 ID 记录真实面板访问的控件，供测试核对详情和自选。
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new PanelElement());
      return elements.get(id);
    },
    // 为搜索和自选生成同一组测试原生控件。
    createElement(tag) { return new PanelElement(tag); },
    // 支持通过一个文档片段整体更新列表。
    createDocumentFragment() { return new PanelElement(); }
  });
  let watchUpdate;
  // 将本机 Worker 的真实发布接口接到模拟面板，覆盖跨面板排序版本。
  host.panels.post = (name, payload) => { if (name === 'desk.watchChanged') watchUpdate?.(payload); };
  const fakeBridge = {
    // 绑定面板的正式 Worker RPC 方法去掉 desk 前缀后的测试入口。
    plugin: {
      // 调用模拟 Orca 的同一路由及发布事件名。
      request(name, data) { return host.request(name.slice(5), data); },
      // 仅订阅当前测试关心的自选结构变化。
      on(name, callback) { if (name === 'desk.watchChanged') watchUpdate = callback; }
    },
    // 图表主题订阅不影响测试报价。
    on() {}
  };
  let animation;
  const globals = {
    document: fakeDocument, orca: fakeBridge,
    // 保存下一帧的滚动回调，让测试按实际时间顺序触发。
    requestAnimationFrame(callback) { animation = callback; return 1; },
    // 验证放下或取消时停止滚动。
    cancelAnimationFrame() { animation = undefined; },
    IntersectionObserver: class {
      // 传递面板初始可见的观测结果。
      constructor(callback) { callback([{ isIntersecting: true, intersectionRatio: 1 }]); }
      // 测试用 visibilitychange 模拟后续隐藏和恢复。
      observe() {}
    },
    ResizeObserver: class {
      // 测试不触发 Canvas 尺寸观察。
      observe() {}
    }
  };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    // 清理注入的浏览器对象，避免影响其他用例。
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : Reflect.deleteProperty(globalThis, name));
  }
  // 让桥、Worker 缓存和 DOM 异步任务在检查断言前完成。
  const flush = () => new Promise(setImmediate);
  await import('../src/panel.mjs');
  await flush();
  const list = elements.get('watch-list');
  const percentCell = (index) => list.children[index].children[1].children[2]; // 从真实渲染结果读取涨跌列。
  assert.equal(elements.get('high').textContent, '355.00');
  assert.equal(percentCell(3).textContent, '0.00%');
  assert.equal(percentCell(3).className, 'watch-change flat');
  t.mock.timers.tick(QUOTE_REFRESH - 1);
  await flush();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(elements.get('high').textContent, '356.00');
  assert.match(elements.get('detail').title, /10:00:10.*延迟快照/s);
  assert.equal(elements.get('volume').textContent, '—');
  assert.equal(elements.get('volume').className, 'flat');
  // 读取面板实际生成的三列，名称在其专用容器内保留完整文本。
  function watchColumns(row) {
    const [identity, price, percent] = row.children[1].children;
    assert.equal(row.children[1].children.length, 3);
    return [identity.children[0].textContent, price.textContent, percent.textContent];
  }
  assert.deepEqual(watchColumns(list.children[0]), ['腾讯控股', '351.00', '−1.13%']);
  assert.deepEqual(watchColumns(list.children[1]), ['小米集团', '24.00', '—']);
  assert.deepEqual(watchColumns(list.children[2]), ['阿里巴巴', '82.00', '+2.50%']);
  assert.equal(percentCell(0).className, 'watch-change loss');
  assert.equal(percentCell(1).className, 'watch-change flat');
  assert.equal(percentCell(2).className, 'watch-change gain');
  assert.equal(list.children[0].children[1].children[0].dataset.old, 'true');
  assert.match(list.children[0].children[1].title, /00700.*HKD\nTickFlow.*延迟快照/s);
  // 走真实面板的委托事件，为模拟事件附上对应的手柄、坐标或按键。
  function trigger(target, type, properties) {
    const event = new Event(type, { cancelable: true });
    for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
  }
  const alibaba = list.children[2].children[1];
  alibaba.dispatchEvent(new Event('click'));
  assert.equal(elements.get('open').textContent, '80.00');
  assert.equal(elements.get('high').textContent, '82.00');
  assert.equal(elements.get('low').textContent, '79.00');
  assert.equal(elements.get('previous').textContent, '80.00');
  assert.equal(elements.get('volume').textContent, '20,000');
  assert.equal(calls.length, 2);
  fakeDocument.hidden = true;
  fakeDocument.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(30 * 1000);
  await flush();
  assert.equal(calls.length, 2);
  fakeDocument.hidden = false;
  fakeDocument.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(elements.get('high').textContent, '85.00');
  assert.deepEqual(calls.map(({ time }) => time), [0, 10000, 40000]); // 恢复可见后立即补取，隐藏期间没有请求。
  assert.equal(daily, watch.length);
  const mainland = list.children[3].children[1];
  mainland.dispatchEvent(new Event('click'));
  assert.equal(elements.get('high').textContent, '45.00');
  assert.equal(elements.get('open').textContent, '—');
  assert.equal(elements.get('previous').textContent, '41.00');
  assert.match(elements.get('detail').title, /北京时间/);
  assert.equal(calls.length, 3);
  const original = list.children;
  const grip = original[0].children[0];
  trigger(list, 'pointerdown', { target: grip, button: 0, isPrimary: true, pointerId: 7, clientY: 20 });
  trigger(list, 'pointermove', { pointerId: 7, clientY: 165 });
  assert.equal(original[0].dataset.dragging, 'true');
  assert.equal(original[3].dataset.drop, 'after');
  animation();
  assert(list.scrollTop > 0);
  t.mock.timers.tick(QUOTE_REFRESH);
  await flush();
  assert.equal(list.children, original);
  assert.equal(elements.get('high').textContent, '46.00');
  trigger(list, 'pointerup', { pointerId: 7, clientY: 165 });
  await flush();
  assert.equal(animation, undefined);
  assert.equal(grip.captured, undefined);
  const readOrder = async () => (await host.request('state')).watch.map((item) => item.symbol); // 核对 Worker 真实保存的顺序。
  assert.deepEqual(await readOrder(), ['XHKG:01810','XHKG:09988','XSHE:002714','XHKG:00700']);
  assert.equal((await host.request('state')).selected, 'XSHE:002714');
  assert.equal(fakeDocument.activeElement.dataset.action, 'reorder');
  const endGrip = list.children[3].children[0];
  trigger(list, 'keydown', { target: endGrip, key: ' ' });
  trigger(list, 'keydown', { target: endGrip, key: 'Home' });
  assert.equal(list.children[0].dataset.drop, 'before');
  trigger(fakeDocument, 'keydown', { key: 'Escape' });
  assert.equal(list.children[0].dataset.drop, undefined);
  assert.deepEqual(await readOrder(), ['XHKG:01810','XHKG:09988','XSHE:002714','XHKG:00700']);
  const cancelGrip = list.children[3].children[0];
  trigger(list, 'pointerdown', { target: cancelGrip, button: 0, isPrimary: true, pointerId: 8, clientY: 140 });
  trigger(list, 'pointermove', { pointerId: 8, clientY: 5 });
  trigger(list, 'pointercancel', { pointerId: 8 });
  assert.deepEqual(await readOrder(), ['XHKG:01810','XHKG:09988','XSHE:002714','XHKG:00700']);
  const retryGrip = list.children[3].children[0];
  trigger(list, 'keydown', { target: retryGrip, key: 'Enter' });
  trigger(list, 'keydown', { target: retryGrip, key: 'Home' });
  trigger(list, 'keydown', { target: retryGrip, key: 'Enter' });
  await flush();
  assert.deepEqual(await readOrder(), watch.map((item) => item.symbol)); // 键盘上移至首位并恢复原顺序。
  assert.equal((await host.request('state')).selected, 'XSHE:002714');
  const baseline = await host.request('state');
  const firstGrip = list.children[0].children[0];
  trigger(list, 'pointerdown', { target: firstGrip, button: 0, isPrimary: true, pointerId: 9, clientY: 15 });
  trigger(list, 'pointerup', { pointerId: 9, clientY: 15 });
  assert.equal((await host.request('state')).revision, baseline.revision);
  const remoteGrip = list.children[0].children[0];
  trigger(list, 'keydown', { target: remoteGrip, key: 'Enter' });
  const remote = await host.request('watch', { action: 'reorder', symbol: 'XHKG:01810', before: null, base: await readOrder() });
  assert.equal(list.children[1].dataset.symbol, 'XHKG:01810');
  trigger(fakeDocument, 'keydown', { key: 'Escape' });
  assert.equal(list.children.at(-1).dataset.symbol, 'XHKG:01810');
  watchUpdate(baseline);
  assert.equal(list.children.at(-1).dataset.symbol, 'XHKG:01810');
  assert.equal((await host.request('state')).revision, remote.revision);
  const remove = list.children.find((row) => row.dataset.symbol === 'XSHE:002714').children[2]; // 删除当前选中项，核对持久化名单及焦点回退。
  remove.focus();
  remove.dispatchEvent(new Event('click'));
  await flush();
  assert.deepEqual(await readOrder(), ['XHKG:00700', 'XHKG:09988', 'XHKG:01810']);
  assert.equal((await host.request('state')).selected, 'XHKG:00700');
  assert.equal(fakeDocument.activeElement.dataset.symbol, 'XHKG:00700');
});

// 同时验证美东夏令时、亚洲跨日、美国节假日提前收市、A 股午休及节假日。
test('沪深京与美股按当地日历调度，港股及 A 股午休不混淆', () => {
  const utc = Date.parse;
  assert.equal(marketQuoteTime(utc('2027-01-04T14:30:00Z'), 'US'), '2027-01-04 09:30:00');
  assert.equal(marketSession('US', utc('2027-03-15T13:30:00Z')).phase, 'regular');
  assert.equal(marketSession('US', utc('2027-03-15T13:29:59Z')).phase, 'preopen');
  assert.equal(marketQuoteTime(utc('2027-03-16T00:01:00Z'), 'US'), '2027-03-15 20:01:00');
  assert.equal(marketSession('US', utc('2027-11-26T18:00:00Z')).phase, 'closed');
  assert.equal(marketSession('US', utc('2027-11-26T17:59:59Z')).phase, 'regular');
  assert.equal(marketSession('US', utc('2027-11-26T18:00:00Z')).finalAt, utc('2027-11-26T18:01:00Z'));
  assert.equal(marketSession('US', utc('2027-12-24T16:00:00Z')).closed, true);
  assert.equal(marketSession('CN', hkTime('2027-02-05','10:00:00')).closed, true);
  assert.equal(marketSession('HK', hkTime('2027-02-05','10:00:00')).phase, 'regular');
  assert.equal(marketSession('CN', hkTime('2027-01-04','11:31:00')).phase, 'lunch');
  assert.equal(marketSession('HK', hkTime('2027-01-04','11:31:00')).phase, 'regular');
  assert.equal(marketSession('CN', hkTime('2027-01-04','14:58:00')).phase, 'auction');
  assert.equal(marketSession('CN', hkTime('2027-01-04','15:00:00')).phase, 'closed');
});

// 覆盖沪深京、美股类别、ETF 和跨市场区域校验，并明确区分报价时点及延迟标记。
test('跨市场代码和币种准确，盘前盘后及延迟数据独立标注', () => {
  assert.equal(tickflowCode('XSHG:600519'), '600519.SH');
  assert.equal(tickflowCode('XSHE:002714'), '002714.SZ');
  assert.equal(tickflowCode('BJSE:920163'), '920163.BJ');
  assert.equal(tickflowCode('BRK-B'), 'BRK.B.US');
  assert.equal(tickflowCode('SPY'), 'SPY.US');
  const now = Date.parse('2027-01-04T21:15:00Z');
  const make = (symbol, region, currency) => ({ symbol, region, currency, last_price: 1, timestamp: now }); // 用统一报时验证身份过滤。
  const data = [make('AAPL.US', 'CN', 'USD'), make('SPY.US', 'US', 'USD'), make('600519.SH', 'CN', 'HKD')];
  assert.deepEqual(Object.keys(parseSnapshots({ data }, now, ['AAPL', 'SPY', 'XSHG:600519'])), ['SPY']);
  assert.equal(quoteStatus({ timestamp: now }, 'US', now), '盘外 · 最近快照');
  assert.equal(quoteStatus({ timestamp: Date.parse('2027-01-04T14:29:00Z') }, 'US', Date.parse('2027-01-04T14:30:00Z')), '盘前 · 最近快照');
  assert.equal(quoteStatus({ timestamp: Date.parse('2027-01-04T21:00:01Z') }, 'US', now), '收盘附近 · 最近快照');
  assert.equal(quoteStatus({ timestamp: Date.parse('2027-01-04T15:00:00Z'), delayed: true }, 'US', Date.parse('2027-01-04T15:00:10Z')), '交易时段 · 延迟快照');
});

// 模拟混合权限失败后的分市场回退，盘中的另一市场仍可按全局额度更新。
test('港股授权失败不冻结同期 A 股，混合批次按地区复核', async () => {
  let now = hkTime('2027-01-04','10:00:00');
  const rosters = [];
  const symbols = ['XHKG:00700','XSHE:002714'];
  const host = mockOrca(new Map(), new Map([[tickflowSecret,'fixture']]));
  // 模拟 TickFlow 禁止港股的账户，A 股带真实地区标识并可继续取价。
  const feed = createTickflow(host, async (url) => {
    rosters.push(new URL(url).searchParams.get('symbols'));
    if (url.includes('.HK')) return new Response('', { status: 403 });
    return Response.json({ data: [{ symbol:'002714.SZ', region:'CN', last_price:40, timestamp:now }] });
  }, () => now); // 逐次推进十秒节拍并检查路径是否跨地区阻塞。
  await feed.batch(symbols, 'auto', symbols[0]);
  now += QUOTE_REFRESH;
  const denied = await feed.batch(symbols, 'auto', symbols[0]);
  now += QUOTE_REFRESH;
  const latest = await feed.batch(symbols, 'auto', symbols[0]);
  assert.deepEqual(rosters, ['00700.HK,002714.SZ','00700.HK','002714.SZ']);
  assert.equal(denied.entries[symbols[0]].error.code, 'entitlement');
  assert.equal(latest.entries[symbols[0]].error.code, 'entitlement');
  assert.equal(latest.entries[symbols[1]].snapshot.close, 40);
});

// 用旧版数组启动，从不同交易所相同数字代码测试稳定标识、选股与排序跨重载。
test('自选排序以市场代码为准，结构升级保留原记录和最新选中的证券', async () => {
  const cn = { symbol: 'XSHE:000001', name: '深圳', type: '证券' };
  const hk = { symbol: 'XHKG:00001', name: '香港', type: '证券' };
  const us = { symbol: 'AAPL', name: 'Apple', type: '股票' };
  const host = mockOrca(new Map([['watch-market', [cn, hk, us]]]), new Map([['existing', 'fixture']]));
  activate(host);
  assert.equal((await host.request('state')).selected, cn.symbol);
  await host.request('watch', { action: 'select', symbol: hk.symbol });
  const previous = [cn.symbol, hk.symbol, us.symbol];
  const [first, late, last] = await Promise.all([
    host.request('watch', { action: 'reorder', symbol: cn.symbol, before: null, base: previous }),
    host.request('watch', { action: 'reorder', symbol: us.symbol, before: cn.symbol, base: previous }),
    host.request('watch', { action: 'select', symbol: us.symbol })
  ]);
  assert.deepEqual(first.watch, [hk, us, cn]);
  assert.equal(first.selected, hk.symbol);
  assert.equal(late.error.code, 'watch_conflict');
  assert.deepEqual(late.watch, [hk, us, cn]);
  assert.equal(last.selected, us.symbol);
  const restarted = mockOrca(host.saved, host.secretsMap);
  activate(restarted);
  assert.deepEqual(await restarted.request('state'), { watch: [hk, us, cn], selected: us.symbol, revision: 3 });
  assert.equal(restarted.secretsMap.get('existing'), 'fixture');
});

// 加入或移除后的旧排序不会覆盖最新名单，非法和原位移动也不会触发写入。
test('过期、非法、原位移动与存储失败不会损坏自选或选中状态', async () => {
  const initial = [{ symbol:'AAPL',name:'Apple' }, { symbol:'XHKG:00001',name:'港股' }];
  const host = mockOrca(new Map([['watch-market', initial]]));
  const set = host.storage.set;
  let writes = 0;
  let writable = true;
  // 记录真实写入并可模拟失败，保证测试可区分无操作与成功保存相同数据。
  host.storage.set = async (key, value) => {
    writes += 1;
    if (!writable) throw Error('test storage failure');
    return set(key, value);
  };
  activate(host);
  const previous = ['AAPL','XHKG:00001'];
  assert.equal((await host.request('watch', { action:'reorder', symbol:'AAPL', before:'XHKG:00001', base:previous })).selected, 'AAPL');
  assert.equal(writes, 0);
  assert.equal((await host.request('watch', { action:'reorder', symbol:'AAPL', before:'SPY', base:previous })).error.code, 'invalid_input');
  assert.equal(writes, 0);
  writable = false;
  assert.equal((await host.request('watch', { action:'reorder', symbol:'AAPL', before:null, base:previous })).error.code, 'storage');
  assert.deepEqual(await host.request('state'), { watch: initial, selected:'AAPL', revision:0 });
  writable = true;
  const added = await host.request('watch', { action:'add', symbol:'SPY', item:{symbol:'SPY',name:'SPY',type:'ETF'} });
  const stale = await host.request('watch', { action:'reorder', symbol:'AAPL', before:null, base:previous });
  assert.deepEqual(stale.watch, added.watch);
  assert.equal(stale.error.code, 'watch_conflict');
  assert.equal(stale.selected, 'SPY');
  const removed = await host.request('watch', { action:'remove', symbol:'SPY' });
  assert.deepEqual(removed.watch, initial);
  assert.equal(removed.selected, 'AAPL');
});

// 使用可确定排序的美股格式代码生成隔离名单，避免发出任何面向真实标的的查询。
function testWatchRows(count) {
  const rows = [];
  for (let index = 0; index < count; index++) {
    rows.push({ symbol: 'FIX' + index, name: '测试自选 ' + (index + 1), type: '股票' });
  }
  return rows;
}

// 按 worker 的保存版本读取全部自选片段，用于校验跨桥接分页的完整性。
async function readWatchPages(host, first) {
  let page = first;
  const watch = [...page.watch];
  while (page.next) {
    page = await host.request('state', { offset: page.next, revision: page.revision });
    assert.equal(page.restart, undefined);
    watch.push(...page.watch);
  }
  return { watch, selected: page.selected, revision: page.revision };
}

// 从旧版数组输入逐条添加第十三只和后续证券，覆盖多段回执、重开、排序、去重和删除。
test('自选可超过十二只及桥接分页，重开后完整保留顺序、删除与选股', async () => {
  const fixture = testWatchRows(265);
  const host = mockOrca(new Map([['watch-market', fixture.slice(0, 12)]]));
  activate(host);
  for (const item of fixture.slice(12)) {
    const reply = await host.request('watch', { action: 'add', symbol: item.symbol, item });
    assert.equal(reply.error, undefined, item.symbol);
  }
  const reopened = mockOrca(host.saved);
  activate(reopened);
  const first = await reopened.request('state');
  assert.equal(first.watch.length, 128);
  const full = await readWatchPages(reopened, first);
  assert.deepEqual(full.watch, fixture);
  assert.equal(full.selected, 'FIX264');
  const selected = await reopened.request('watch', { action: 'select', symbol: 'FIX100' });
  assert.equal(selected.selected, 'FIX100');
  assert.equal((await reopened.request('state', { offset: first.next, revision: first.revision })).restart, true);
  const duplicate = await reopened.request('watch', { action: 'add', symbol: 'FIX12.US', item: { symbol: 'FIX12.US', name: '同一证券' } });
  assert.equal(duplicate.revision, selected.revision);
  const codes = fixture.map(watchSymbol);
  const move = await reopened.request('watch', { action: 'reorder', symbol: 'FIX264', before: 'FIX0', base: codes });
  const moved = await readWatchPages(reopened, move);
  assert.equal(moved.watch[0].symbol, 'FIX264');
  assert.equal(moved.selected, 'FIX100');
  const removed = await reopened.request('watch', { action: 'remove', symbol: 'FIX100' });
  const newest = await readWatchPages(reopened, removed);
  assert.equal(newest.watch.length, 264);
  assert.equal(newest.selected, 'FIX264');
  assert(!newest.watch.map(watchSymbol).includes('FIX100'));
  assert.deepEqual(host.saved.get('watch-market').watch, newest.watch);
});

// 提取完整交易身份，保留 A 股、港股前导零和美股类别股格式。
function watchSymbol(item) { return item.symbol; }

// 对远多于两批的自选逐轮验证，覆盖盘中、手动整轮和只读分页，不访问真实 TickFlow。
test('长自选自动公平轮换，手动刷新逐批覆盖休市，分段读取不产生额外网络请求', async () => {
  const rows = testWatchRows(133);
  const codes = rows.map(watchSymbol);
  const watch = [...rows, { symbol: 'XHKG:00700', name: '隔离港股' }];
  const host = mockOrca(new Map([['watch-market', watch]]), new Map([[tickflowSecret, 'fixture']]));
  let time = Date.parse('2027-01-04T15:00:00Z');
  const batches = [];
  // 根据测试时钟读取市场时段，合成回执沿用真实供应商格式。
  function now() { return time; }
  // 记录每批供应商代码，并回传精确匹配的测试快照。
  async function fetcher(url) {
    const symbols = new URL(url).searchParams.get('symbols').split(',');
    batches.push({ time, symbols });
    const data = [];
    for (const symbol of symbols) data.push({ symbol, region: symbol.endsWith('.HK') ? 'HK' : 'US', last_price: 1, timestamp: time });
    return Response.json({ data });
  }
  activate(host, undefined, createTickflow(host, fetcher, now));
  for (let round = 0; round < 33; round++) {
    await host.request('snapshots', { mode: 'auto', focus: 'FIX0', updatesOnly: true });
    time += QUOTE_REFRESH;
  }
  assert.equal(batches.length, 33);
  const automatic = new Set(batches.flatMap(batchSymbols));
  assert.equal(automatic.size, 133);
  assert(automatic.has('FIX132.US'));
  assert(!automatic.has('00700.HK'));
  const byFilter = await host.request('snapshots', { mode: 'cache', symbols: codes.slice(100) });
  assert.equal(Object.keys(byFilter.entries).length, 33);
  const cache = await host.request('snapshots', { mode: 'cache' });
  assert.equal(cache.next, 128);
  const last = await host.request('snapshots', { mode: 'cache', offset: cache.next });
  assert.equal(Object.keys(last.entries).length, 6);
  assert.equal(batches.length, 33);
  time = Date.parse('2027-01-05T02:00:00Z'); // 香港已开市，美股已休市。
  const sweep = time;
  let result;
  do {
    result = await host.request('snapshots', { mode: 'manual', focus: 'FIX0', updatesOnly: true, sweep });
    time += QUOTE_REFRESH;
    if (batches.length > 65) assert.fail('整轮手动刷新没有结束');
  } while (result.manualPending);
  assert.equal(result.manualPending, false);
  const manual = batches.slice(33);
  const rotated = manual.flatMap(batchSymbols);
  assert.equal(rotated.length, watch.length);
  assert.equal(new Set(rotated).size, watch.length);
  assert(rotated.includes('00700.HK'));
  for (let index = 0; index < batches.length; index++) {
    assert(batches[index].symbols.length <= 5);
    if (index > 0) assert(batches[index].time - batches[index - 1].time >= QUOTE_REFRESH);
    if (index >= 6) assert(batches[index].time - batches[index - 6].time >= HK_MINUTE);
  }
});

// 汇总每次网络调用的代码，以检查任何有效标的都能获得一次轮转。
function batchSymbols(batch) { return batch.symbols; }
