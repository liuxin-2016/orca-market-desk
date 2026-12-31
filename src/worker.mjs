import { createProvider, failure } from './provider.mjs';
import { createOpenFeed } from './open-feed.mjs';
import { listing } from './data.mjs';
import { codeLookup, codeResult, matchNames, verifiedTsm } from './search.mjs';
import { createDirectoryIndex, createSearchPages, parseUsTerm, rankedResults, searchIdentity } from './security-search.mjs';
import { createUsDirectory } from './us-directory.mjs';
import { createHkDirectory } from './hk-directory.mjs';
import { createTickflow } from './tickflow.mjs';
import { snapshotSymbols, tickflowCode } from './market-session.mjs';
import { WATCH_PAGE_SIZE, watchPage } from './watch-pages.mjs';

const defaults = [
  { symbol: 'XSHG:600519', name: '贵州茅台', type: '股票' },
  { symbol: 'AAPL', name: 'Apple', type: '股票' },
  { symbol: 'XSHE:000002', name: '万科A', type: '股票' },
  { symbol: 'XHKG:00700', name: '腾讯控股', type: '股票' }
];
const watchKey = 'watch-market';
const quoteKey = 'last-market-quotes';
const secretKeys = new Set(['tickflow-api-key', 'alpha-vantage-key', 'tushare-token']);
let activeDirectories = [];

// 注册港美目录、行情、自选和自备凭据接口；测试可分别替换数据源。
export default function activate(orca, open = createOpenFeed(), tickflow = createTickflow(orca), directoryOverride, hkOverride) {
  const alpha = createProvider(orca);
  const tushare = createProvider(orca, undefined, true);
  const index = createDirectoryIndex();
  const hkIndex = createDirectoryIndex();
  const pages = createSearchPages();
  // 刷新后向面板报告目录状态，下载数据和凭据只在 worker 内处理。
  const directory = directoryOverride ?? createUsDirectory(orca.storage, {
    notify(status) { return orca.panels.post?.('desk.directoryChanged', status); }
  });
  const hkDirectory = hkOverride ?? createHkDirectory(orca.storage, {
    // 使用既有 Tushare 权限读取基础名称；未配置时只使用单独的免密 TickFlow 标的服务。
    async licensed() {
      const token = await credential('tushare-token');
      return token ? tushare.directory(true, token) : null;
    },
    // 区分港美两套更新状态，任一市场故障不改变另一市场的状态。
    notify(status) { return orca.panels.post?.('desk.hkDirectoryChanged', status); }
  });
  activeDirectories = [directory, hkDirectory];
  const inFlight = new Map();
  let tail = Promise.resolve();

  // 顺序处理本地读改写，避免多个面板更新自选或缓存时覆盖彼此的数据。
  async function mutate(operation) {
    const work = tail.then(operation);
    // 写入失败仅由当前调用处理，后续操作仍然可以执行。
    tail = work.catch(() => {});
    return work;
  }

  // 兼容旧版数组和新版自选记录，恢复顺序、选股与版本号。
  async function state() {
    const saved = await orca.storage.get(watchKey);
    const watch = Array.isArray(saved) ? saved : Array.isArray(saved?.watch) ? saved.watch : defaults;
    // 旧版数组或已移除的选中项回退到当前首项，空列表保持无选中。
    const selected = watch.some((item) => item.symbol === saved?.selected) ? saved.selected : watch[0]?.symbol ?? '';
    return { watch, selected, revision: saved?.revision ?? 0 };
  }

  // 密钥库不可用时仍可继续使用免密行情，故障不会泄露凭据或中断整个搜索。
  async function credential(key) {
    try { return await orca.secrets.get(key); } catch { return null; }
  }

  // 统一包裹 Orca 面板桥，内部异常只返回固定错误提示。
  function handle(name, handler) {
    // 每次请求独立处理，异常时用同一安全回执兜底。
    orca.panels.handle('desk.' + name, async (input) => {
      try { return await handler(input ?? {}); } catch { return failure('storage'); }
    });
  }

  // 自选状态按保存版本分页；读到已变更的旧页时，从新版本首段重新读取。
  handle('state', async ({ offset = 0, revision }) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % WATCH_PAGE_SIZE) return failure('invalid_input');
    const current = await state();
    if (offset && current.revision !== revision) return { ...watchPage(current), restart: true };
    return watchPage(current, offset);
  });
  handle('directory', directory.start);
  handle('hkDirectory', hkDirectory.start);

  // 只返回指定供应商是否已配置，密钥值和 Orca 错误详情留在 worker。
  handle('credentialStatus', async ({ key }) => {
    if (!secretKeys.has(key)) return failure('invalid_input');
    try { return { configured: Boolean(await orca.secrets.get(key)) }; } catch { return failure('secure_store'); }
  });

  // 仅允许三个已知服务将用户明确填写的值存入 Orca 私有密钥库，清除需显式选择删除。
  handle('credentialWrite', async ({ key, action, value }) => {
    if (!secretKeys.has(key) || !['save', 'remove'].includes(action)) return failure('invalid_input');
    const cleaned = typeof value === 'string' ? value.trim() : '';
    if (action === 'save' && (!cleaned || cleaned.length > 512 || /[^\x21-\x7e]/.test(cleaned))) return failure('invalid_input');
    try {
      if (action === 'save') await orca.secrets.set(key, cleaned);
      else await orca.secrets.delete(key);
    } catch { return failure('secure_store'); }
    return { configured: action === 'save' };
  });

  // 并行补查 A 股和本地未匹配的美股英文名；明确交易所代码仍以已核验名录为准。
  async function supplementalSearch(term, parsed, local, hk) {
    if (parsed?.explicit && local.status.official) return [];
    const chinese = /\p{Script=Han}/u.test(term);
    const needsEnglish = !chinese && (!local.status.official || !index.search(term, local, parsed).length);
    const [key, token] = await Promise.all([credential('alpha-vantage-key'), credential('tushare-token')]);
    const feeds = [];
    if (chinese) feeds.push(open.search(term, true));
    if (needsEnglish) feeds.push(open.search(parsed?.explicit ? parsed.symbol : term, false));
    if (key && (chinese || needsEnglish)) {
      feeds.push(alpha.search(parsed?.explicit ? parsed.symbol : term, key, chinese ? 'CN' : 'US'));
    }
    if (token && !parsed?.explicit) {
      feeds.push(domesticDirectory(term, false, token));
      if (!hk.status.official) feeds.push(domesticDirectory(term, true, token));
    }
    return Promise.all(feeds.map(recoverSearch));
  }

  // 将 Tushare 的沪深和港股目录折叠为相关名称，不让其覆盖美股身份。
  async function domesticDirectory(term, hongKong, token) {
    const result = await tushare.directory(hongKong, token);
    return result.error ? result : { data: matchNames(term, 'AUTO', result.data, Infinity) };
  }

  // 单个名称供应商异常不影响其他市场或本地目录。
  async function recoverSearch(feed) {
    try { return await feed; } catch { return failure('provider'); }
  }

  // 使用稳定分页。港股明确代码优先查当前目录，其他市场继续保留原代码识别规则。
  handle('search', async ({ term, page }) => {
    if (page !== undefined) return pages.page(page?.id, page?.offset) ?? {
      data: [], error: { code: 'search_expired', message: '搜索结果已过期，请重新搜索。' }
    };
    term = typeof term === 'string' ? term.normalize('NFKC').trim() : '';
    if (!term || term.length > 64 || /[\x00-\x1f\x7f]/.test(term)) return failure('invalid_input');
    const tsm = verifiedTsm(term);
    if (term.toUpperCase() === '2330.TW') return { data: [], notice: '台积电台股 2330 暂未覆盖。可用 TSM 搜索其美股 ADR。' };
    const symbol = codeLookup(term);
    if (symbol && listing(symbol).exchange === 'XHKG') return searchHkCode(symbol, term);
    if (symbol) return { data: [codeResult(symbol)], notice: term === '2330'
      ? '按港股代码 02330 识别。台积电台股 2330.TW 暂未覆盖。' : '按代码识别，报价以可用来源为准。' };
    if (symbol === '') return { data: [], notice: '未识别受支持的证券代码，可试 600519.SH、000002.SZ 或 00700.HK。' };
    const local = await directory.read();
    if (tsm && (!local.status.official || index.find('TSM', local))) {
      return { data: [{ ...tsm, type: 'ADR', venue: 'NYSE', verified: Boolean(local.status.official) }], notice: '台积电美国存托凭证（ADR）· 纽约证券交易所 · USD' };
    }
    const parsed = parseUsTerm(term);
    const exact = parsed && index.find(parsed.symbol, local);
    const hk = await hkDirectory.read();
    const [current, feeds] = await Promise.all([state(), exact ? [] : supplementalSearch(term, parsed, local, hk)]);
    const data = rankedResults(term, local, index, current.watch, feeds, parsed, hk, hkIndex);
    const partial = feeds.some(searchFailed);
    const degradation = local.status.official && hk.status.official ? '部分 A 股名称来源暂不可用。' :
      local.status.official ? '部分 A 股或港股名称来源暂不可用。' : '部分名称来源暂不可用。';
    const notice = data.length ? partial ? degradation : '' : partial ? '未找到匹配。' + degradation : '未找到匹配的证券。';
    return pages.add(data, notice, local.status, hk.status);
  });

  // 港股代码匹配统一成五位；目录可用时不把缺失代码当作挂牌，降级时保留待核验候选。
  async function searchHkCode(symbol, term) {
    const local = await hkDirectory.read();
    const candidate = hkIndex.find(symbol, local, true);
    let notice = '';
    if (!candidate) notice = local.status.official ? '当前港股目录未收录该代码。' : '港股目录暂不可用，代码待核验。';
    if (term === '2330') notice = (notice ? notice + ' ' : '') + '按港股代码 02330 识别。台积电台股 2330.TW 暂未覆盖。';
    const data = candidate ? [candidate] : local.status.official ? [] : [{ ...codeResult(symbol), verified: false }];
    return { data, notice, hkStatus: local.status };
  }

  // 从安全供应商回执判断目录是否处于部分降级。
  function searchFailed(result) { return Boolean(result.error); }

  // 授权日线优先，失败时读取各市场官方免密日线；坏回执保留之前的有效行情。
  async function loadQuote(symbol, item, refresh) {
    const cache = await orca.storage.get(quoteKey);
    const saved = Object.hasOwn(cache ?? {}, symbol) ? cache[symbol] : null;
    if (!refresh && saved?.until > Date.now()) return saved;
    const key = await credential(item.tushare ? 'tushare-token' : 'alpha-vantage-key');
    const feed = item.tushare ? tushare : alpha;
    const authorized = key ? await feed.series(symbol, key, refresh) : null;
    const incoming = authorized?.data?.length
      ? { ...authorized, source: item.tushare ? 'Tushare' : 'Alpha Vantage' }
      : await open.series(symbol);
    if (incoming.error && !incoming.data?.length) {
      let error = incoming.error;
      if (error.code === 'market_unavailable') {
        // 未覆盖的市场直接说明原因；已有授权时报告供应商真实的失败状态。
        error = key ? authorized.error : { ...error, message: item.label + '暂无免密收盘价。仍可加入自选。' };
      }
      return saved ? { ...saved, stale: true, error } : { error };
    }
    const value = { ...incoming, until: Date.now() + 15 * 60000 };
    // 只有来源新鲜度不倒退才更新本地缓存，供应商回退较旧时继续显示最后已知行情。
    const previousDay = saved?.data?.at(-1)?.date;
    const incomingDay = incoming.data.at(-1).date;
    if (previousDay > incomingDay ||
      (previousDay === incomingDay && incoming.kind === 'reference' && saved.kind !== 'reference')) {
      return { ...saved, stale: true, ...(authorized?.error ? { error: authorized.error } : {}) };
    }
    if (incoming.stale) return incoming;
    try {
      // 缓存最近查看的 24 个标的，避免积累全市场或保留无限制的历史缓存。
      await mutate(async () => {
        const current = { ...await orca.storage.get(quoteKey) };
        delete current[symbol];
        current[symbol] = value;
        const ids = Object.keys(current);
        for (const id of ids.slice(0, Math.max(0, ids.length - 24))) delete current[id];
        await orca.storage.set(quoteKey, current);
      });
    } catch {
      // 缓存不可写时，当前从网络取得的行情仍可展示。
    }
    return value;
  }

  // 合并面板同时发出的同一日线请求，保留此前的授权与参考价路径。
  async function legacySeries(symbol, refresh) {
    const item = listing(symbol);
    if (!item) return failure('invalid_input');
    if (inFlight.has(symbol)) return inFlight.get(symbol);
    try {
      const work = loadQuote(symbol, item, refresh === true);
      inFlight.set(symbol, work);
      return await work;
    } finally {
      inFlight.delete(symbol);
    }
  }

  // 单证券查询调度全名单轮换，但只回传指定证券；旧调用仍可回退至历史日线。
  handle('series', async ({ symbol, refresh }) => {
    if (tickflowCode(symbol)) {
      const symbols = snapshotSymbols((await state()).watch);
      if (symbols.includes(symbol)) {
        const { entries } = await tickflow.batch(symbols, refresh === true ? 'manual' : 'open', symbol, [symbol]);
        if (entries[symbol]) return entries[symbol];
      }
    }
    return legacySeries(symbol, refresh);
  });

  // 历史图独立读原有日线来源，快照请求与高频轮询均不会触发此入口。
  handle('history', async ({ symbol, refresh }) => legacySeries(symbol, refresh));

  // 以全部持久自选安排真实取价，分页或筛选只影响回执，后续页仅读缓存。
  handle('snapshots', async ({ symbols, mode, focus, offset = 0, updatesOnly = false, sweep }) => {
    if (!['open', 'auto', 'manual', 'cache'].includes(mode) ||
        !Number.isSafeInteger(offset) || offset < 0 || offset % WATCH_PAGE_SIZE ||
        (offset && mode !== 'cache') || (symbols !== undefined && (!Array.isArray(symbols) || !symbols.length || !symbols.every(tickflowCode))) ||
        (sweep !== undefined && (mode !== 'manual' || !Number.isSafeInteger(sweep) || sweep <= 0))) return failure('invalid_input');
    const watch = snapshotSymbols((await state()).watch);
    const filter = symbols && new Set(symbols);
    const wanted = filter ? watch.filter((symbol) => filter.has(symbol)) : watch; // 筛选不能扩大真实自选。
    if (!wanted.length) return { entries: {} };
    const end = offset + WATCH_PAGE_SIZE;
    const view = updatesOnly && !filter ? 'delta' : wanted.slice(offset, end);
    const result = await tickflow.batch(watch, mode, watch.includes(focus) ? focus : undefined, view, sweep);
    return Array.isArray(view) && end < wanted.length ? { ...result, next: end } : result;
  });

  // 原子保存完整名单；结构变更通知首段，其余由面板分页，通知失败不影响已提交的保存。
  async function saveWatch(watch, selected, revision, changed = true) {
    const value = { watch, selected, revision: revision + 1 };
    await orca.storage.set(watchKey, value);
    const page = watchPage(value);
    if (changed) {
      try { await orca.panels.post?.('desk.watchChanged', page); } catch {}
    }
    return page;
  }

  // 排序只接受基于当前名单的单行移动；冲突会分段回传新版，旧面板不会覆盖先到达的修改。
  function reorderWatch(current, { base, symbol, before }) {
    const { watch, selected } = current;
    // 检查每个位置的完整市场代码，缺项、重复或过期的名单都返回当前已保存状态。
    if (!Array.isArray(base) || base.length !== watch.length || !watch.every((item, index) => item.symbol === base[index])) {
      return { ...watchPage(current), error: { code: 'watch_conflict', message: '自选已变更，已恢复最新顺序，请重新排序。' } };
    }
    const from = base.indexOf(symbol);
    if (from < 0 || (before !== null && (before === symbol || !base.includes(before)))) return failure('invalid_input');
    const to = before === null ? watch.length : base.indexOf(before);
    if (to === from + 1) return watchPage(current);
    const next = [...watch];
    const [item] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, item);
    return saveWatch(next, selected, current.revision);
  }

  // 增删、选股和排序共用串行写入；逐只加入无数量上限，仍以规范市场代码去重。
  handle('watch', (input) => mutate(async () => {
    // 串行任务需要重新读取最新名单，避免并发保存覆盖原有顺序或选中状态。
    const { action, symbol, item } = input;
    if (!listing(symbol)) return failure('invalid_input');
    const current = await state();
    const { watch, selected, revision } = current;
    if (action === 'reorder') return reorderWatch(current, input);
    // 统一在删除和新增去重时比较市场加代码的身份。
    const previous = watch.filter((row) => row.symbol !== symbol);
    if (action === 'select') {
      if (previous.length === watch.length) return failure('invalid_input');
      return selected === symbol ? watchPage(current) : saveWatch(watch, symbol, revision, false);
    }
    if (action === 'remove') {
      if (previous.length === watch.length) return watchPage(current);
      return saveWatch(previous, selected === symbol ? previous[0]?.symbol ?? '' : selected, revision);
    }
    if (action !== 'add' || item?.symbol !== symbol || typeof item.name !== 'string' || !item.name.trim()) return failure('invalid_input');
    if (previous.length !== watch.length) return watchPage(current);
    for (const row of watch) {
      if (searchIdentity(row.symbol) === searchIdentity(symbol)) return watchPage(current);
    }
    const type = ['ETF', 'ADR', '股票'].includes(item.type) ? item.type : '证券';
    return saveWatch([...watch, { symbol, name: item.name.trim().slice(0, 120), type }], symbol, revision);
  }));
}

// Orca 重载时停止港美目录的旧计时器，防止开发热重载重复下载。
export function deactivate() {
  for (const directory of activeDirectories) directory.stop?.();
  activeDirectories = [];
}
