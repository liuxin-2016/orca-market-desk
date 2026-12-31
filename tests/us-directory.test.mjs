import test from 'node:test';
import assert from 'node:assert/strict';
import activate from '../src/worker.mjs';
import { createUsDirectory, parseListings, parseTickflowUs } from '../src/us-directory.mjs';
import { createOpenFeed } from '../src/open-feed.mjs';
import { createProvider } from '../src/provider.mjs';
import { tickflowCode } from '../src/market-session.mjs';

const nasdaqHeader = 'Symbol|Security Name|Market Category|Test Issue|Financial Status|Round Lot Size|ETF|NextShares';
const today = Date.parse('2026-12-31T17:00:00Z');
const aDay = 86400000;
const nasdaqRows = [
  ['COST','Costco Wholesale Corporation - Common Stock'], ['NVDA','NVIDIA Corporation - Common Stock'],
  ['MSFT','Microsoft Corporation - Common Stock'], ['JEPQ','JPMorgan Nasdaq Equity Premium Income ETF','Y'],
  ['TST','Test Company - Common Stock','N','Y'], ['WARR','Test Company - Warrants']
];
const others = [
  ['TSM','Taiwan Semiconductor Manufacturing Company Ltd.'], ['BRK.B','Berkshire Hathaway - Class B Common Stock'],
  ['BRKC','Berkshire Class B Option Income Strategy ETF','Y','P'], ['MUSA','Murphy USA Inc. Common Stock'],
  ['TGLS','Tecnoglass Holdings Inc. Common Stock'], ['RLI','RLI Corp. Common Stock (DE)'],
  ['SPY','State Street SPDR S&P 500 ETF Trust','Y','P'], ['VOO','Vanguard S&P 500 ETF','Y','P'],
  ['AVUV','Avantis U.S. Small Cap Value ETF','Y','P'], ['SGOV','iShares 0-3 Month Treasury Bond ETF','Y']
];

// 生成足量的 Nasdaq Listed 合成记录；测试可单独推进文件版本。
function directoryText(date = '1231202603:01') {
  const lines = [nasdaqHeader];
  for (const [symbol, name, etf = 'N', testIssue = 'N'] of nasdaqRows) {
    lines.push([symbol, name, 'Q', testIssue, 'N', '100', etf, 'N'].join('|'));
  }
  for (let i = 0; i < 2050; i++) {
    const symbol = 'QB' + i.toString(36).toUpperCase();
    lines.push([symbol, 'Synthetic broad benchmark ETF ' + i, 'Q', 'N', 'N', '100', 'Y', 'N'].join('|'));
  }
  lines.push('File Creation Time: ' + date + '|||||||');
  return lines.join('\r\n');
}

// 模拟 TickFlow 的 JSON 结构，目录中故意加入一个已退市样本验证过滤。
function tickflowBody(drop) {
  const data = [{ code: 'BRLIR', symbol: 'BRLIR.US', name: 'Inactive', exchange: 'US', region: 'US', type: 'stock', status: 'delisted' }];
  for (const [code, name, etf] of others) {
    if (code !== drop) data.push({ code, name, symbol: code + '.US', exchange: 'US', region: 'US', type: etf === 'Y' ? 'etf' : 'stock' });
  }
  for (let i = 0; i < 4000; i++) {
    const code = 'VB' + i.toString(36).toUpperCase();
    data.push({ code, name: 'Synthetic US ETF ' + i, symbol: code + '.US', exchange: 'US', region: 'US', type: 'stock' });
  }
  return { exchange: 'US', data, count: data.length };
}

// 建立内存存储和可替换请求，保留已存在的自选及旧分类股代码，模拟 worker 再启动。
function harness() {
  const saved = new Map([['watch-market', { watch: [
    { symbol: 'BRK-B', name: 'Berkshire Hathaway', type: '股票' }, { symbol: 'BRLIR', name: 'Inactive symbol', type: '股票' }
  ], selected: 'BRK-B', revision: 7 }]]);
  const handlers = new Map();
  const changes = [];
  const calls = [];
  let clock = today;
  let responseDay = '1231202603:01';
  let blocked = false;
  let drop = '';
  let saveError = false;
  let corrupt = false;
  const orca = {
    storage: {
      // 读取以模拟本机重启后的状态。
      async get(key) { return saved.get(key); },
      // 模拟无法提交新版目录时单次写入失败。
      async set(key, value) {
        if (saveError && key === 'us-directory-v1') throw new Error('disk error');
        saved.set(key, value);
      }
    },
    secrets: {
      // 测试不访问真实凭据或网络供应商。
      async get() { return null; }
    },
    panels: {
      // 保存待测试的真实 worker 接口。
      handle(key, handler) { handlers.set('' + key, handler); }
    }
  };
  // 通过实际 worker 输入协议查询，而不是直接拼装结果。
  function invoke(name, data) { return handlers.get('desk.' + name)(data); }
  // 只允许实际使用的两个端点，并模拟其中一路失败或截断。
  async function request(url, options) {
    assert.equal(options.redirect, 'error');
    calls.push(url);
    if (url === 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt') return new Response(directoryText(responseDay));
    assert.equal(url, 'https://free-api.tickflow.org/v1/exchanges/US/instruments');
    if (blocked) return new Response('', { status: 429 });
    if (corrupt) return Response.json({ exchange: 'US', data: [], count: 0 });
    return Response.json(tickflowBody(drop));
  }
  // 返回假时钟当前时间，测试不会等待真实的一天。
  function now() { return clock; }
  // 保存刷新通知供测试验证失败、旧目录与就绪前后的状态。
  function notify(status) { changes.push(status); }
  // 构建独立目录对象，继续使用同一个持久层。
  function create() { return createUsDirectory(orca.storage, { request, now, notify }); }
  // 根据不同测试场景推进服务器版本、时钟及故障条件。
  function advance(options) {
    clock += options.ms ?? 0;
    responseDay = options.day ?? responseDay;
    blocked = options.blocked ?? false;
    corrupt = options.corrupt ?? false;
    saveError = options.saveError ?? false;
    drop = options.drop ?? drop;
  }
  return { orca, create, advance, invoke, saved, calls, changes };
}

// 模拟 BaoStock 正常提供国内市场名称，确保同一查询依然可以跨市场。
async function domesticSearch(term, china) {
  return { data: china && term === '腾讯' ? [{ symbol: 'XHKG:00700', name: '腾讯控股', type: '股票' }] : [] };
}

// 只取候选符号，以便验证精确相关度及分页不重号。
function symbolOf(item) { return item.symbol; }

// 覆盖目录下载、旧数据隔离及其上真实的分词、排序、筛选和分页入口。
test('跨市场搜索兼容中英文、交易所前缀和类别股，精确代码置顶并分页', async () => {
  const env = harness();
  const inventory = env.create();
  try {
    const refresh = await inventory.run();
    assert.equal(refresh.official, true);
    assert.equal(refresh.count, 6064);
    activate(env.orca, { search: domesticSearch }, {}, inventory);
    for (const [term, symbol] of [
      ['开市客','COST'], ['開市客','COST'], ['好市多','COST'], ['Costco Wholesale','COST'],
      ['台積電','TSM'], ['標普500','SPY'], ['RLI公司','RLI'],
      ['BRK-B','BRK.B'], ['BRK.B','BRK.B'], ['NYSE:BRK-B','BRK.B'],
      ['MSFT.US','MSFT'], ['NASDAQ:NVDA','NVDA'], ['musa','MUSA'], ['泰克諾玻璃','TGLS'],
      ['超短期美債','SGOV'], ['美國小盤價值','AVUV'], ['Avantis Small Cap','AVUV'],
      ['摩根大通納斯達克股票溢價收益','JEPQ'], ['腾讯','XHKG:00700']
    ]) {
      const result = await env.invoke('search', { term });
      assert.equal(result.data[0]?.symbol, symbol, term);
      assert.notEqual(result.data[0].verified, false, term);
    }
    assert.equal((await env.invoke('search', { term: '台積電' })).data[0].type, 'ADR');
    for (const term of ['NYSE:NVDA', 'ZZZZZZ', 'BRLIR', 'TST', 'WARR']) {
      const result = await env.invoke('search', { term });
      assert.deepEqual(result.data, [], term);
      assert.match(result.notice, /未找到/);
    }
    const first = await env.invoke('search', { term: 'ETF' });
    assert.equal(first.data.length, 12);
    assert.ok(first.total > 4000);
    const second = await env.invoke('search', { page: first.next });
    assert.equal(second.data.length, 12);
    assert.equal(new Set([...first.data, ...second.data].map(symbolOf)).size, 24);
    assert.equal((await env.invoke('search', { page: { id: first.next.id, offset: 7 } })).error.code, 'search_expired');
    const existing = await env.invoke('watch', { action: 'add', symbol: 'BRK.B', item: { symbol: 'BRK.B', name: 'Berkshire Hathaway' } });
    assert.equal(existing.revision, 7);
    assert.equal(existing.selected, 'BRK-B');
    assert.deepEqual(existing.watch.map(symbolOf), ['BRK-B', 'BRLIR']);
  } finally { inventory.stop(); }
});

// 模拟第一次断线、续传前重启、有效更新、供应商回滚、截断及写盘失败。
test('只接受完整的双源目录，失败保留最后成功版并跨进程退避', async () => {
  const env = harness();
  const versions = [];
  try {
    env.advance({ blocked: true });
    let inventory = env.create();
    versions.push(inventory);
    assert.equal((await inventory.run()).state, 'unavailable');
    const count = env.calls.length;
    inventory.stop();
    inventory = env.create();
    versions.push(inventory);
    assert.equal((await inventory.run()).state, 'unavailable');
    assert.equal(env.calls.length, count);
    activate(env.orca, { search: domesticSearch }, {}, inventory);
    assert.equal((await env.invoke('search', { term: '好市多' })).data[0].verified, false);
    assert.equal((await env.invoke('search', { term: 'ZZZZZZ' })).data[0].verified, false);
    env.advance({ ms: 5 * 60000 });
    assert.equal((await inventory.run()).state, 'ready');
    const original = env.saved.get('us-directory-v1');
    env.advance({ ms: aDay, day: '0101202703:01', drop: 'MUSA', corrupt: true });
    assert.equal((await inventory.run()).state, 'cached');
    assert.strictEqual(env.saved.get('us-directory-v1'), original);
    inventory.stop();
    inventory = env.create();
    versions.push(inventory);
    assert.equal((await inventory.read()).status.state, 'cached');
    assert.ok((await inventory.read()).rows.some(hasMusa));
    env.advance({ ms: 5 * 60000, saveError: true });
    assert.equal((await inventory.run()).state, 'cached');
    assert.strictEqual(env.saved.get('us-directory-v1'), original);
    env.advance({ ms: 10 * 60000 });
    assert.equal((await inventory.run()).state, 'ready');
    assert.equal((await inventory.read()).rows.some(hasMusa), false);
    const current = env.saved.get('us-directory-v1');
    env.advance({ ms: aDay, day: '1231202603:01' });
    assert.equal((await inventory.run()).state, 'cached');
    assert.strictEqual(env.saved.get('us-directory-v1'), current);
  } finally {
    for (const inventory of versions) inventory.stop();
  }
});

// 辅助判断供应商新版本是否移除了原有的在市代码。
function hasMusa(row) { return row[0] === 'MUSA'; }

// 假时钟推进完整一天，验证已经打开过面板的 worker 无须用户再次查询也会刷新。
test('每日定时刷新由 worker 自动触发，失败状态也会通知面板', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const env = harness();
  const inventory = env.create();
  try {
    assert.equal((await inventory.start()).state, 'updating');
    await inventory.run();
    assert.equal(env.calls.length, 2);
    env.advance({ ms: aDay, blocked: true, day: '0101202703:01' });
    t.mock.timers.tick(aDay);
    // 先让定时任务启动并进入网络读取，再用公开方法等待同一刷新结束。
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(env.calls.length, 4);
    await inventory.run();
    assert.equal(env.changes.at(-1)?.state, 'cached');
  } finally { inventory.stop(); }
});

// 在 HTTP 200 下仍拒绝非证券文件、错误日期、不完整 JSON 或重复代码。
test('两套目录均核对格式、规模和证券身份', () => {
  assert.throws(() => parseListings('<html>blocked</html>'), /directory_shape/);
  assert.throws(() => parseListings(nasdaqHeader + '\nFile Creation Time: 1231202603:01|||||||'), /directory_incomplete/);
  assert.throws(() => parseListings(directoryText('0231202603:01')), /directory_shape/);
  const incomplete = tickflowBody();
  incomplete.count += 1;
  assert.throws(() => parseTickflowUs(incomplete), /directory_shape/);
  const duplicate = tickflowBody();
  duplicate.data.push(duplicate.data[1]);
  duplicate.count += 1;
  assert.throws(() => parseTickflowUs(duplicate), /directory_duplicate/);
});

// 验证旧自选的裸代码供应商映射，回报数据只能来自正确的交易代码。
test('历史日线和 TickFlow 分别使用规范美股代码及供应商后缀', async () => {
  const publicFeed = createOpenFeed(// 拦截实际 Market History 请求，确认旧类别股格式不会打到错误路径。
    async (url) => {
      assert.equal(url.pathname, '/api/v1/bars/stocks/us/BRK.B/1d');
      return Response.json({ bars: [{ symbol: 'BRK.B', timestamp: '2026-12-30T20:00:00Z', close: 1 }] });
    }
  );
  assert.equal((await publicFeed.series('BRK-B')).data.length, 1);
  const { orca } = harness();
  const alpha = createProvider(orca, // 验证授权日线也接收规范代码，且不会回显凭据。
    async (url) => {
      assert.equal(url.searchParams.get('symbol'), 'MSFT');
      return Response.json({ 'Meta Data': { '2. Symbol': 'MSFT' }, 'Time Series (Daily)': { '2026-12-30': { '4. close': 1 } } });
    }
  );
  assert.equal((await alpha.series('MSFT.US', 'fixture')).data.length, 1);
  assert.equal(tickflowCode('MSFT.US'), 'MSFT.US');
  assert.equal(tickflowCode('BRK-B'), 'BRK.B.US');
});
