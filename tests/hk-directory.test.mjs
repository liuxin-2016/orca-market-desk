import test from 'node:test';
import assert from 'node:assert/strict';
import activate from '../src/worker.mjs';
import { createHkDirectory, parseTickflowHk } from '../src/hk-directory.mjs';
import { createTickflow } from '../src/tickflow.mjs';
import { fold } from '../src/search.mjs';

const now = Date.parse('2026-12-31T17:00:00+08:00');
const sampleNames = [
  ['00700', '腾讯控股'], ['09988', '阿里巴巴-W'], ['00388', '香港交易所'], ['01810', '小米集团-W'],
  ['00341', '大家乐集团'], ['02318', '中国平安'], ['00197', '亨泰'], ['01913', '普拉达']
];

// 构造官方结构的最小标的条目；可注入标记用于证明非港元及已退市被排除。
function record(code, name, extra = {}) {
  return { symbol: code + '.HK', exchange: 'HK', code, region: 'HK', type: 'stock', name, ...extra };
}

// 生成满足安全阈值的独立合成市场，不使用供应商付费数据或用户名单。
function payload(drop) {
  const data = [
    record('03333', '中国恒大', { status: 'delisted' }),
    record('80700', '腾讯控股-R', { currency: 'CNY' }),
    record('09023', '美元柜台', { currency: 'USD' }),
    record('03000', '测试债券', { type: 'bond' })
  ];
  for (const [code, name] of sampleNames) if (code !== drop) data.push(record(code, name));
  for (let i = 4000; i < 5260; i += 1) data.push(record(String(i).padStart(5, '0'), '合成测试证券 ' + i));
  return { exchange: 'HK', count: data.length, data };
}

// 初始化独立私有存储、试验时钟和真实 worker 的挂载入口。
function harness() {
  const saved = new Map([['watch-market', {
    watch: [{ symbol: 'XHKG:00700', name: '腾讯控股', type: '股票' }], selected: 'XHKG:00700', revision: 3
  }]]);
  const handlers = new Map();
  const events = [];
  let time = now;
  let requests = 0;
  let mode = 'ready';
  let removed;
  const orca = {
    storage: {
      // 模拟 Orca 的读取和保存，重建 worker 后仍可读到原快照。
      async get(key) { return saved.get(key); },
      // 仅把输出保存到本测试的 Map。
      async set(key, value) { saved.set(key, value); }
    },
    secrets: {
      // 行情测试只提供虚构凭据；目录请求本身没有密钥。
      async get(key) { return key === 'tickflow-api-key' ? 'fixture' : null; }
    },
    panels: {
      // 注册真实 worker 方法，测试调用与面板使用同一接口。
      handle(name, callback) { handlers.set(name, callback); }
    }
  };

  // 模拟官方免密端点、截断负载和网络中断，检查未给免密服务发送任何凭据。
  async function request(url, options) {
    assert.equal(url, 'https://free-api.tickflow.org/v1/exchanges/HK/instruments');
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'error');
    requests += 1;
    if (mode === 'offline') throw new Error('offline');
    const next = payload(removed);
    if (mode === 'truncated') next.count += 1;
    return Response.json(next);
  }

  // 返回同一假时钟，保证跨日至刷新仍能重复验证。
  function clock() { return time; }
  // 捕获刷新状态而不保存或外发目录正文。
  function notify(item) { events.push(item); }
  // 创建新的目录 worker 视图，复用缓存和退避。
  function create(licensed) { return createHkDirectory(orca.storage, { request, now: clock, notify, licensed }); }
  // 调用实际注册的搜索和行情处理方法。
  function invoke(name, input) { return handlers.get('desk.' + name)(input); }
  // 推进时间并切换源故障、离线及挂牌变更的注入条件。
  function move(ms, nextMode, drop) { time += ms; mode = nextMode; removed = drop; }
  // 提供累计请求次数验证退避跨进程保留。
  function count() { return requests; }
  return { saved, orca, events, create, invoke, move, count };
}

// 模拟不可访问的中文远程点查，港股本地目录仍可返回中英文及 A/H 同名。
async function noNames() { return { error: { code: 'offline' } }; }

// 只读取回执代码，便于比较跨市场及分页结果。
function symbolOf(item) { return item.symbol; }

// 核查实测案例对应的精确代码、港元柜台以及非港代码不串到港股。
test('港股名称、短长代码、后缀、前缀和 A/H 同名走同一份已核验目录', async () => {
  const env = harness();
  const inventory = env.create();
  try {
    assert.equal((await inventory.run()).count, 1268);
    activate(env.orca, { search: noNames }, {}, undefined, inventory);
    for (const [q, expected] of [
      ['腾讯控股','00700'], ['騰訊控股','00700'], ['Tencent Holdings','00700'], ['700','00700'], ['00700','00700'],
      ['700.HK','00700'], ['00700.hk','00700'], ['HKEX : 700','00700'], ['阿里巴巴','09988'], ['09988','09988'],
      ['香港交易所','00388'], ['香港交易及結算所有限公司','00388'], ['Hong Kong Exchanges and Clearing','00388'], ['00388','00388'],
      ['小米集团','01810'], ['小米集團','01810'], ['Xiaomi','01810'], ['大樂家',''], ['大家樂集團','00341'],
      ['Cafe de Coral','00341'], ['亨泰','00197'], ['HKEX:01913','01913']
    ]) {
      const found = await env.invoke('search', { term: q });
      if (!expected) assert.deepEqual(found.data, [], q);
      else {
        assert.equal(found.data[0]?.symbol, 'XHKG:' + expected, q);
        assert.equal(found.data[0].verified, true, q);
      }
    }
    const same = await env.invoke('search', { term: '中國平安' });
    assert.deepEqual(same.data.map(symbolOf), ['XSHG:601318', 'XHKG:02318']);
    for (const q of ['03333', '09997', '不存在的代码测试']) {
      const result = await env.invoke('search', { term: q });
      assert.deepEqual(result.data, [], q);
      assert.match(result.notice, /未收录|未找到/);
    }
    assert.equal(fold('Taiwan 00700'), 'TAIWAN00700');
    assert.equal(fold('銘鈺'), '铭钰');
  } finally { inventory.stop(); }
});

// 验证网络失败、目录截断和真实更新移除旧代码时，持久目录仍具备和美股同样的版控保障。
test('港股初次离线使用内置名，坏刷新及重启保留旧版并严格退避', async () => {
  const env = harness();
  let inventory = env.create();
  try {
    env.move(0, 'offline');
    assert.equal((await inventory.run()).state, 'unavailable');
    activate(env.orca, { search: noNames }, {}, undefined, inventory);
    assert.equal((await env.invoke('search', { term: '香港交易所' })).data[0].verified, false);
    assert.equal((await env.invoke('search', { term: '09997' })).data[0].name, '代码待核验');
    env.move(300000, 'ready');
    assert.equal((await inventory.run()).state, 'ready');
    const original = env.saved.get('hk-directory-v1');
    env.move(86400000, 'truncated', '00341');
    assert.equal((await inventory.run()).state, 'cached');
    assert.strictEqual(env.saved.get('hk-directory-v1'), original);
    const oldCount = env.count();
    inventory.stop();
    inventory = env.create();
    assert.equal((await inventory.run()).state, 'cached');
    assert.equal(env.count(), oldCount);
    activate(env.orca, { search: noNames }, {}, undefined, inventory);
    assert.equal((await env.invoke('search', { term: '大家樂' })).data[0].symbol, 'XHKG:00341');
    env.move(300000, 'ready', '00341');
    assert.equal((await inventory.run()).state, 'ready');
    assert.deepEqual((await env.invoke('search', { term: '00341' })).data, []);
  } finally { inventory.stop(); }
});

// 测试供应商计数及市场校验，可安全识别假成功和多柜台数据。
test('港股目录拒绝坏结构，已退市及非港元代码不进入当前快照', () => {
  // 官方返回的计数必须对应实际行数。
  assert.throws(() => parseTickflowHk({ ...payload(), count: 1 }), /directory_shape/);
  const rows = parseTickflowHk(payload());
  for (const [symbol] of rows) assert.doesNotMatch(symbol, /:(03333|80700|09023|03000)$/);
});

// 验证授权名单只补同一发行人的名称，并能在公共同步失败且覆盖足够时独立使用。
test('授权港股名单补英文名时保留公共目录成员及证券身份', async () => {
  const env = harness();
  // 构造授权名单异步回执，包含一条不匹配的旧发行人名称。
  async function licensed() {
    const rows = [];
    for (const [symbol, label] of parseTickflowHk(payload())) {
      const short = symbol === 'XHKG:00197' ? '旧公司' : label;
      const long = symbol === 'XHKG:01913' ? 'Prada S.p.A.' : symbol === 'XHKG:00197' ? 'Former Issuer' : label;
      rows.push([symbol, short, long]);
    }
    return { data: rows };
  }
  const inventory = env.create(licensed);
  try {
    assert.equal((await inventory.run()).source, 'TickFlow + Tushare');
    activate(env.orca, { search: noNames }, {}, undefined, inventory);
    assert.equal((await env.invoke('search', { term: 'Prada' })).data[0].symbol, 'XHKG:01913');
    assert.deepEqual((await env.invoke('search', { term: 'Former Issuer' })).data, []);
    env.move(86400000, 'offline');
    assert.equal((await inventory.run()).source, 'Tushare');
    assert.equal((await env.invoke('search', { term: 'Prada' })).data[0].symbol, 'XHKG:01913');
  } finally { inventory.stop(); }
});

// 在完全隔离的存储中通过搜索命中添加港股，确认原有 TickFlow 批量仍使用五位代码和港区。
test('由目录命中加入自选后仍走原有 HKD 快照路径', async () => {
  const env = harness();
  const inventory = env.create();
  const receive = [];
  // 只拦截合成测试自选的实际快照调用，避免触碰用户行情计划。
  async function quote(url) {
    const symbols = new URL(url).searchParams.get('symbols');
    receive.push(symbols);
    return Response.json({ data: [
      { symbol: '00341.HK', region: 'HK', currency: 'HKD', last_price: 10.5, timestamp: now }
    ] });
  }
  // 让行情休市状态及时取一次缓存缺失的手动快照。
  function quoteClock() { return now; }
  try {
    await inventory.run();
    activate(env.orca, { search: noNames }, createTickflow(env.orca, quote, quoteClock), undefined, inventory);
    const result = await env.invoke('search', { term: 'Cafe de Coral' });
    const item = result.data[0];
    const saved = await env.invoke('watch', { action: 'add', symbol: item.symbol, item });
    assert.equal(saved.selected, 'XHKG:00341');
    const price = await env.invoke('snapshots', { mode: 'manual', focus: item.symbol });
    assert.equal(price.entries[item.symbol].snapshot.close, 10.5);
    assert.match(receive[0], /00341\.HK/);
  } finally { inventory.stop(); }
});
