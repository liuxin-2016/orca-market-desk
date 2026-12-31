import { listing, normalizeUsCode, summarize } from './data.mjs';
import { mountWatchDrag } from './watch-drag.mjs';
import { isActiveSession, marketQuoteTime, marketSession, quoteRegion, quoteStatus, snapshotSymbols, QUOTE_REFRESH } from './market-session.mjs';
import { codeResult } from './search.mjs';
import { WATCH_PAGE_SIZE } from './watch-pages.mjs';

const $ = (id) => document.getElementById(id); // 通过固定 ID 访问当前面板的原生控件。
const format = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const integer = new Intl.NumberFormat('en-US');
let ready = false;
let watch = [];
let watchRevision = 0;
let queuedWatch;
let snapshotWatch = new Set();
let selected = '';
let quotes = new Map();
let history = new Map();
let version = 0;
let searchVersion = 0;
let selectionVersion = 0;
let searchResults = [];
let searchNext = null;
let searchTotal = 0;
let searchTerm = '';
let searchLoading = false;
let directoryStatus;
let hkDirectoryStatus;
let pending = new Set();
let mutating = false;
let inView = false;
let snapshotTimer;
let nextSnapshotPoll = 0;
let previousPhase;
let snapshotsOpened = false;
let snapshotDeferred = false;
let snapshotPending = false;
let snapshotHydrate = true;
let manualSweep;
let credentialRevision = 0;

// 价格字段缺失时显示占位符，保留极低价格的有效数字。
function price(value) {
  if (value === null || value === undefined) return '—';
  if (Math.abs(value) >= 0.01 || !value) return format.format(value);
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 }).format(value);
}

// 根据涨跌方向选择前缀，文字同时包含符号以避免依赖颜色理解报价。
function signed(value, suffix = '') {
  return value === null ? '—' : (value > 0 ? '+' : value < 0 ? '−' : '') + price(Math.abs(value)) + suffix;
}

// 统一证券涨跌色，平盘与缺失报价使用中性灰。
function tone(value) {
  return value > 0 ? 'gain' : value < 0 ? 'loss' : 'flat';
}

// 用 textContent 构建供应商字符串，避免代码或名称成为可执行 HTML。
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

// 统一根据消息内容切换状态区域，空消息不会占布局高度。
function status(id, text) {
  const element = $(id);
  element.textContent = text;
  element.hidden = !text;
}

// 调用 Orca 面板桥；失败时仅显示 Stock market 的重试提示，避免暴露框架异常或请求参数。
async function request(name, input = {}) {
  try {
    return await orca.plugin.request('desk.' + name, input);
  } catch {
    return { error: { code: 'bridge', message: 'Stock market 暂时无法加载，请重试。' } };
  }
}

// 显示选定来源是否已经配置；切换供应商或收起设置时丢弃旧回执和未提交输入。
async function readCredentialStatus() {
  const current = ++credentialRevision;
  $('credential-value').value = '';
  $('credential-remove').disabled = true;
  if (!$('credentials').open) return;
  const result = await request('credentialStatus', { key: $('credential-provider').value });
  if (current !== credentialRevision) return;
  $('credential-remove').disabled = !result.configured;
  status('credential-status', result.error?.message ?? (result.configured ? '已配置自备密钥。' : '尚未配置。'));
}

// 将密钥直接交给 worker 加密存储，立即清空输入，不打印请求或等待后续行情。
async function writeCredential(action) {
  const current = ++credentialRevision;
  const field = $('credential-value');
  const key = $('credential-provider').value;
  const value = action === 'save' ? field.value.trim() : '';
  if (action === 'save' && !value) {
    status('credential-status', '请输入对应供应商的密钥。');
    field.focus();
    return;
  }
  field.value = '';
  $('credential-save').disabled = true;
  $('credential-remove').disabled = true;
  $('credential-provider').disabled = true;
  const result = await request('credentialWrite', { key, action, ...(value ? { value } : {}) });
  $('credential-save').disabled = false;
  $('credential-provider').disabled = false;
  if (current !== credentialRevision || result.error) {
    await readCredentialStatus();
    if (result.error && $('credentials').open) status('credential-status', result.error.message);
    return;
  }
  $('credential-remove').disabled = !result.configured;
  status('credential-status', result.configured ? '已保存。下次行情请求将使用此授权。' : '已移除此密钥。');
}

// 逐段恢复完整自选；并发写入时放弃旧片段，重新从 worker 最新版本开始。
async function completeWatch(first) {
  if (!first.next) return first;
  let page = first;
  let rows = [...first.watch];
  let restarts = 0;
  while (page.next) {
    page = await request('state', { offset: page.next, revision: page.revision });
    if (page.error) return page;
    if (page.restart) {
      rows = [];
      if (++restarts > 3) return { error: { code: 'watch_conflict', message: '自选正在更新，请重试。' } };
    }
    rows.push(...page.watch);
  }
  return { watch: rows, selected: page.selected, revision: page.revision, ...(first.error ? { error: first.error } : {}) };
}

// 按持久化身份读取自选；旧美股的点号、连字符和 .US 可匹配同一搜索结果。
function tracked(symbol) {
  const market = listing(symbol);
  for (const item of watch) if (item.symbol === symbol) return item;
  if (market?.exchange !== 'US') return undefined;
  for (const item of watch) if (normalizeUsCode(item.symbol) === market.code) return item;
  return undefined;
}

// 从卡片内的列表按钮读取当前焦点证券，异步更新列表时恢复其焦点。
function focusedRow(container) {
  const button = document.activeElement;
  return container.contains(button) ? { symbol: button.dataset.symbol, action: button.dataset.action } : null;
}

// 向重绘后的同一证券控件恢复焦点，删除后回退到新选中控件或搜索框。
function focusRow(container, target, fallback) {
  if (!target) return;
  for (const button of container.querySelectorAll('button')) {
    if (button.dataset.symbol === target.symbol && button.dataset.action === target.action && !button.disabled) {
      button.focus({ preventScroll: true });
      return;
    }
  }
  if (fallback) fallback.focus({ preventScroll: true });
}

// 启用单一搜索和刷新入口，区分日线和单点参考价。
function renderSource() {
  $('mode').textContent = '行情';
  $('source-note').textContent = '按各市场当地交易日';
  $('query').disabled = false;
  $('search-button').disabled = false;
  $('refresh').hidden = false;
}

// 为自选行和详情统一选择报价与来源，保留旧数据、延迟或参考价的说明。
function describeQuote(item) {
  const market = listing(item.symbol);
  const savedName = item.name?.trim();
  const hasName = savedName && savedName !== '代码待核验' && savedName !== item.symbol && savedName !== market.code;
  const knownName = hasName ? savedName : codeResult(item.symbol).name;
  const name = knownName === '代码待核验' ? market.code : knownName;
  const snapshotEntry = quotes.get(item.symbol);
  const entry = snapshotEntry?.snapshot ? snapshotEntry : history.get(item.symbol) ?? snapshotEntry;
  const quote = entry?.snapshot ?? summarize(entry?.data ?? []);
  const reference = entry?.kind === 'reference';
  const tooltip = [name + ' · ' + market.code + ' · ' + market.label + ' · ' + market.currency];
  let old = false;
  if (entry?.snapshot) {
    const region = quoteRegion(item.symbol);
    const state = quoteStatus(entry.snapshot, region);
    tooltip.push(entry.source + ' · ' + market.local + ' ' + marketQuoteTime(entry.snapshot.timestamp, region) + ' · ' + state);
    old = /旧数据|快照时间较早|延迟快照/.test(state);
  } else if (quote) {
    tooltip.push((entry.source ?? '本地缓存') + ' · ' + (reference ? '持仓参考价 · 披露日期 ' : '日线 · ' + market.local + '收盘日 ') + quote.date);
  } else {
    tooltip.push(pending.has(item.symbol) || (snapshotPending && snapshotWatch.has(item.symbol)) ? '正在加载报价' : '暂无报价');
  }
  if (quote && entry?.stale) {
    old = true;
    tooltip.push(reference ? '旧参考价' : '旧数据');
  }
  const error = entry?.error ?? snapshotEntry?.error;
  if (error?.message) tooltip.push(error.message);
  return { market, name, quote, reference, tooltip, old };
}

// 自选单行显示名称、股价和涨跌幅，完整身份和报价状态通过悬停与辅助技术提供。
// 优先显示快照；拿起行时保留原有节点，避免行情重绘中断排序。
function renderWatch() {
  if (sorter.active()) return;
  const list = $('watch-list');
  const focus = focusedRow(list);
  const fragment = document.createDocumentFragment();
  let selectedButton;
  $('watch-count').textContent = watch.length + ' 只';
  $('refresh').disabled = !watch.length || pending.size > 0 || snapshotPending;
  status('watch-empty', watch.length ? '' : '自选为空。搜索证券即可添加。');
  for (const item of watch) {
    const row = node('li', undefined, 'watch-row');
    row.dataset.symbol = item.symbol;
    const button = node('button', undefined, 'watch-button');
    button.type = 'button';
    button.dataset.symbol = item.symbol;
    button.dataset.action = 'select';
    button.setAttribute('aria-pressed', String(item.symbol === selected));
    if (item.symbol === selected) selectedButton = button;
    const { market, name, quote, reference, tooltip, old } = describeQuote(item);
    const identity = node('span', undefined, 'watch-identity');
    identity.append(node('strong', name, 'watch-name'));
    const grip = node('button', '⠿', 'icon-button reorder');
    grip.type = 'button';
    grip.disabled = watch.length < 2;
    grip.title = '拖动排序 · 空格或回车拿起 · 方向键移动';
    grip.dataset.symbol = item.symbol;
    grip.dataset.action = 'reorder';
    grip.dataset.name = name;
    grip.setAttribute('aria-label', '调整 ' + name + '（' + market.code + '）的顺序');
    grip.setAttribute('aria-describedby', 'watch-sort-help');
    grip.setAttribute('aria-pressed', 'false');
    if (old) identity.dataset.old = 'true';
    button.title = tooltip.join('\n');
    button.setAttribute('aria-description', tooltip.join('。'));
    const percent = !reference && Number.isFinite(quote?.percent) ? quote.percent : null;
    const priceClass = quote?.close == null ? 'watch-price flat' : 'watch-price';
    button.append(identity, node('strong', price(quote?.close), priceClass),
      node('span', signed(percent, '%'), 'watch-change ' + tone(percent)));
    // 点击或键盘激活时切换详情，保留现有价格序列供快速返回。
    button.addEventListener('click', () => select(item.symbol));
    const remove = node('button', '×', 'icon-button remove');
    remove.type = 'button';
    remove.dataset.symbol = item.symbol;
    remove.dataset.action = 'remove';
    remove.setAttribute('aria-label', '移除 ' + market.code + ' · ' + market.label);
    // 从当前模式的持久化列表移除此证券，失败时保留现有列表。
    remove.addEventListener('click', () => changeWatch('remove', item));
    row.append(grip, button, remove);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  focusRow(list, focus, selectedButton ?? $('query'));
}

// 同步五项统计和行情状态。参考价只有收盘值，避免将披露数据填入交易统计。
function renderDetail() {
  const item = tracked(selected);
  const view = item ? describeQuote(item) : null;
  const quote = view?.reference ? null : view?.quote;
  const tooltip = view?.tooltip ?? ['暂无选中的证券'];
  const detail = $('detail');
  detail.title = tooltip.join('\n');
  detail.setAttribute('aria-description', tooltip.join('。'));
  const entryError = history.get(selected)?.error ?? quotes.get(selected)?.error;
  status('quote-status', view && !view.quote && !pending.has(selected) && !snapshotPending && entryError ? '暂无行情。' : '');
  for (const field of ['open', 'high', 'low', 'previous', 'volume']) {
    const value = quote?.[field];
    const cell = $(field);
    const hasValue = Number.isFinite(value);
    cell.textContent = hasValue ? (field === 'volume' ? integer.format(value) : price(value)) : '—';
    cell.className = hasValue ? '' : 'flat';
  }
}

// 独立更新历史缓存或快照缓存，暂时失效时仅在同一来源内复用旧数据。
function keepQuote(cache, symbol, result) {
  const previous = cache.get(symbol);
  cache.set(symbol, result.error && !result.data && !result.snapshot && (previous?.snapshot || previous?.data)
    ? { ...previous, error: result.error, stale: true, until: 0 }
    : { ...result, until: result.stale ? 0 : result.until ?? Date.now() + 60000 });
}

// 按需请求原有历史数据，历史加载结果不覆盖同一证券的快照价格。
async function pull(symbol, refresh, current) {
  const item = tracked(symbol);
  if (current !== version || !item || pending.has(symbol)) return;
  pending.add(symbol);
  renderWatch();
  if (selected === symbol) renderDetail();
  const result = await request('history', { symbol, refresh });
  if (current !== version) return;
  pending.delete(symbol);
  if (!tracked(symbol)) return;
  keepQuote(history, symbol, result);
  renderWatch();
  if (selected === symbol) renderDetail();
  return result.error;
}

// 三条通道顺序补取历史日线；共用游标避免长名单反复移动数组元素。
async function refreshWatch(refresh = false) {
  const current = version;
  const symbols = watch.map((item) => item.symbol); // 使用列表快照，避免删改改变遍历次序。
  const first = symbols.indexOf(selected);
  if (first > 0) symbols.unshift(...symbols.splice(first, 1));
  let cursor = 0;
  // 共用队列优先调度选中证券，三条独立任务各自顺序取价。
  async function lane() {
    while (current === version && cursor < symbols.length) {
      const symbol = symbols[cursor++];
      if (!refresh && history.has(symbol)) continue;
      await pull(symbol, refresh, current);
    }
  }
  await Promise.all([lane(), lane(), lane()]);
}

// 首次或名单变化时分段还原快照，后续只接收更新，继续遵循 worker 的共享节流。
async function pullSnapshots(mode) {
  if (!ready || !inView || document.hidden || snapshotPending || !snapshotWatch.size) return;
  const symbols = snapshotWatch;
  const current = version;
  nextSnapshotPoll = Date.now() + QUOTE_REFRESH;
  snapshotPending = true;
  // 自动刷新已有快照时保持行和详情稳定，只在收到返回后才重绘。
  if (mode !== 'auto') {
    renderWatch();
    if (symbols.has(selected)) renderDetail();
  }
  const sweep = mode === 'manual' ? manualSweep : undefined;
  const hydrate = snapshotHydrate;
  const result = await request('snapshots', { mode, focus: selected, updatesOnly: !hydrate && symbols.size > WATCH_PAGE_SIZE,
    ...(sweep ? { sweep } : {}) });
  if (current !== version) return;
  applySnapshots(result);
  let page = result;
  // 后续片段仅读持久快照，不重复触发网络行情批次。
  while (hydrate && page.next && current === version && symbols === snapshotWatch) {
    page = await request('snapshots', { mode: 'cache', offset: page.next, focus: selected });
    if (current !== version) return;
    applySnapshots(page);
  }
  if (hydrate && symbols === snapshotWatch && !page.error) snapshotHydrate = false;
  snapshotPending = false;
  nextSnapshotPoll = Math.max(nextSnapshotPoll, result.nextAt ?? 0);
  if (mode === 'manual') {
    if (!result.manualPending && manualSweep === sweep) manualSweep = undefined;
  } else {
    snapshotDeferred = Boolean(result.deferred);
    if (snapshotDeferred && mode === 'open') snapshotsOpened = false;
  }
  renderWatch();
  if (snapshotWatch.has(selected)) renderDetail();
  pollSnapshots();
}

// 根据回执更新仍在自选的证券；分页和增删交错时不会复活已删除的报价。
function applySnapshots(result) {
  if (result.error) {
    for (const symbol of snapshotWatch) keepQuote(quotes, symbol, result);
    return;
  }
  for (const [symbol, entry] of Object.entries(result.entries ?? {})) {
    if (snapshotWatch.has(symbol)) keepQuote(quotes, symbol, entry);
  }
}

// 可见时依照地区交易日历轮换，手动整轮刷新分批补齐并和正常行情共享同一节拍。
function pollSnapshots() {
  clearTimeout(snapshotTimer);
  if (!ready || !inView || document.hidden) return;
  const now = Date.now();
  if (!snapshotWatch.size) return;
  const regions = new Set([...snapshotWatch].map(quoteRegion));
  let active = false;
  let closingCheck = false;
  let phase = '';
  for (const region of regions) {
    const market = marketSession(region, now);
    active ||= isActiveSession(market);
    const afterClose = market.phase === 'closed' && market.finalAt != null && now >= market.finalAt;
    const key = region + ':' + market.date + ':';
    if (afterClose && !previousPhase?.includes(key + 'after-close')) closingCheck = true;
    phase += key + (afterClose ? 'after-close' : market.phase) + ';';
  }
  const due = Boolean(manualSweep) || !snapshotsOpened || active || closingCheck || snapshotDeferred;
  if (!snapshotPending && due && now >= nextSnapshotPoll) {
    const mode = manualSweep ? 'manual' : snapshotsOpened ? 'auto' : 'open';
    if (mode !== 'manual') {
      snapshotsOpened = true;
      previousPhase = phase;
    }
    void pullSnapshots(mode);
  } else if (!snapshotPending && snapshotWatch.has(selected)) {
    renderDetail();
  }
  if (!closingCheck) previousPhase = phase;
  const delay = snapshotPending ? QUOTE_REFRESH : due ? Math.max(1, nextSnapshotPoll - now) : 30000;
  snapshotTimer = setTimeout(pollSnapshots, Math.min(delay, active ? QUOTE_REFRESH : 30000));
}

// 切换证券后立即刷新五项统计并保存选股，已有报价可直接使用。
function select(symbol, persist = true) {
  selected = symbol;
  if (persist && tracked(symbol)) void saveSelection(symbol, ++selectionVersion, version);
  renderWatch();
  renderDetail();
  if ((history.get(symbol)?.until ?? 0) <= Date.now()) void pull(symbol, false, version);
}

// 选股保存独立于拖动回执，只向当前面板最新的一次选择展示保存错误。
async function saveSelection(symbol, revision, current) {
  const result = await request('watch', { action: 'select', symbol });
  if (result.error && revision === selectionVersion && current === version) {
    status('app-status', '当前选股暂未保存。再次选择该证券可重试。');
  }
}

// 恢复完整自选后重置行情窗口、手动刷新进度和选股状态。
function applyState(result) {
  version += 1;
  ready = true;
  watch = result.watch;
  watchRevision = result.revision ?? 0;
  snapshotWatch = new Set(snapshotSymbols(watch));
  selected = tracked(result.selected)?.symbol ?? watch[0]?.symbol ?? '';
  quotes = new Map();
  history = new Map();
  pending = new Set();
  snapshotPending = false;
  snapshotHydrate = true;
  manualSweep = undefined;
  snapshotsOpened = false;
  snapshotDeferred = false;
  nextSnapshotPoll = 0;
  closeSearch(false);
  $('query').value = '';
  renderSource();
  renderWatch();
  renderDetail();
  void refreshWatch();
  flushWatchUpdate();
  pollSnapshots();
}

// 从首段和后续数据恢复完整名单，再启动目录检查和报价加载。
async function initialize() {
  $('retry').hidden = true;
  status('app-status', '');
  const result = await completeWatch(await request('state'));
  if (result.error) {
    status('app-status', result.error.message);
    $('detail').setAttribute('aria-description', '无法载入自选。');
    $('retry').hidden = false;
    return;
  }
  applyState(result);
  void initializeDirectory();
}

// 并行启动港美目录检查；两条桥接请求独立，后续状态分别由事件通知。
async function initializeDirectory() {
  void readHkDirectoryStatus();
  const master = await request('directory');
  if (master.state) acceptDirectoryStatus(master);
}

// 启动港股目录后台刷新，保留独立回执以区分港美两地网络状态。
async function readHkDirectoryStatus() {
  const result = await request('hkDirectory');
  if (result.state) acceptHkDirectoryStatus(result);
}

// 首次取得美股全量目录时补查当前查询，若用户已翻页则保留旧结果。
function acceptDirectoryStatus(next) {
  const first = !directoryStatus?.official && next.official;
  directoryStatus = next;
  updateDirectorySearch(first);
}

// 首次取得港股目录时补查当前查询；后续刷新不会打断用户手上的分页。
function acceptHkDirectoryStatus(next) {
  const first = !hkDirectoryStatus?.official && next.official;
  hkDirectoryStatus = next;
  updateDirectorySearch(first);
}

// 更新合并说明及必要的补查，保留用户已经使用的分页结果和查询输入。
function updateDirectorySearch(first) {
  renderDirectoryStatus();
  if (first && searchTerm && searchResults.length <= 12 && $('query').value.trim() === searchTerm) {
    void runSearch(searchTerm);
  }
}

// 每个市场只在首次下载或降级时显示说明，并附上当前可用目录日期。
function directoryMessage(market, info) {
  if (info?.state === 'updating' && !info.official) return '正在下载' + market + '目录。暂用内置名称。';
  if (info?.state === 'cached') return market + '目录更新失败。正在使用 ' + info.sourceDate + ' 的目录。';
  if (info?.state === 'unavailable' || info?.state === 'seed') return market + '目录暂不可用。正在使用内置名称。';
  if (info?.state === 'stale') return '正在使用 ' + info.sourceDate + ' 的' + market + '目录。';
  return '';
}

// 合并两地目录状态，正常或暂无相关回执时不占用搜索结果空间。
function renderDirectoryStatus() {
  const notes = [directoryMessage('美股', directoryStatus), directoryMessage('港股', hkDirectoryStatus)];
  status('search-directory', notes.filter(Boolean).join(' '));
}

// 清空搜索和分页状态，关闭后忽略旧回执并把焦点归还搜索框。
function closeSearch(focus = true) {
  searchVersion += 1;
  searchResults = [];
  searchNext = null;
  searchTotal = 0;
  searchTerm = '';
  searchLoading = false;
  $('matches').hidden = true;
  $('matches').setAttribute('aria-busy', 'false');
  if (focus) $('query').focus();
}

// 搜索结果注明上市场所、产品类型和是否已经核验，已有自选仍按原代码打开。
function renderMatches() {
  const list = $('result-list');
  const focus = focusedRow(list);
  const fragment = document.createDocumentFragment();
  for (const item of searchResults) {
    const row = node('li');
    const button = node('button', undefined, 'search-result');
    button.type = 'button';
    button.dataset.symbol = item.symbol;
    button.dataset.action = 'result';
    const identity = node('span', undefined, 'row-identity');
    const market = listing(item.symbol);
    const venue = item.venue && item.venue !== 'US' ? item.venue : market.label;
    const details = item.name === '代码待核验' ? item.name : [item.name, item.type, item.verified === false ? '代码待核验' : ''].filter(Boolean).join(' · ');
    identity.append(node('strong', market.code + ' · ' + venue), node('small', details));
    const present = tracked(item.symbol);
    button.append(identity, node('span', present ? '打开' : '+ 自选', 'add-label'));
    // 已有自选按原始存储键打开；其余先持久化再切换。
    button.addEventListener('click', () => {
      if (present) {
        select(present.symbol);
        closeSearch();
      } else {
        void changeWatch('add', item);
      }
    });
    row.append(button);
    fragment.append(row);
  }
  list.replaceChildren(fragment);
  const more = $('search-more');
  more.hidden = !searchNext;
  more.disabled = searchLoading;
  status('search-count', searchTotal > 1 ? searchResults.length + ' / ' + searchTotal : '');
  focusRow(list, focus, $('query'));
}

// 提交时发起查询，输入期间不调用网络。
function search(event) {
  event.preventDefault();
  const term = $('query').value.trim();
  if (!term || !ready) return;
  void runSearch(term);
}

// 执行新查询或目录就绪后的补查，分别保存港美目录状态并丢弃迟到回执。
async function runSearch(term) {
  const id = ++searchVersion;
  searchTerm = term;
  searchResults = [];
  searchNext = null;
  searchTotal = 0;
  searchLoading = true;
  renderMatches();
  $('matches').hidden = false;
  $('matches').setAttribute('aria-busy', 'true');
  status('search-status', '正在搜索…');
  const result = await request('search', { term });
  if (id !== searchVersion) return;
  searchLoading = false;
  $('matches').setAttribute('aria-busy', 'false');
  searchResults = result.data ?? [];
  searchNext = result.next ?? null;
  searchTotal = result.total ?? searchResults.length;
  if (result.status && !directoryStatus) directoryStatus = result.status;
  if (result.hkStatus && !hkDirectoryStatus) hkDirectoryStatus = result.hkStatus;
  renderDirectoryStatus();
  renderMatches();
  status('search-status', result.error?.message ?? result.notice ?? (searchResults.length ? '' : '没有匹配的证券。'));
}

// 按当前查询凭证加载更多；被关闭或替换后丢弃回执，尾页将键盘焦点交给新增结果。
async function loadSearchMore() {
  if (!searchNext || searchLoading) return;
  const id = searchVersion;
  const offset = searchResults.length;
  const more = $('search-more');
  searchLoading = true;
  more.disabled = true;
  const result = await request('search', { page: searchNext });
  if (id !== searchVersion) return;
  searchLoading = false;
  if (!result.error) searchResults = [...searchResults, ...(result.data ?? [])];
  searchNext = result.next ?? null;
  renderMatches();
  status('search-status', result.error?.message ?? result.notice ?? '');
  if (document.activeElement === more && !searchNext) {
    $('result-list').querySelectorAll('button')[offset]?.focus();
  }
}

// 接受已合并的完整名单；成员变化时分段重读快照，排序本身不触发行情网络。
function adoptWatch(result) {
  if (!Array.isArray(result.watch) || result.revision < watchRevision) return false;
  watchRevision = result.revision ?? watchRevision;
  watch = result.watch;
  const symbols = snapshotSymbols(watch);
  // 组合市场和代码做集合比较，列表位置变化本身不触发请求。
  if (symbols.length !== snapshotWatch.size || symbols.some((symbol) => !snapshotWatch.has(symbol))) {
    snapshotWatch = new Set(symbols);
    snapshotHydrate = true;
    snapshotsOpened = false;
    pollSnapshots();
  }
  return true;
}

// 接收跨面板通知，长名单收到首段后补齐，小名单可直接进入拖动更新队列。
function receiveWatchUpdate(result) {
  if (result.next) {
    void receiveWatchPages(result);
    return;
  }
  if (result.revision <= watchRevision || (queuedWatch && result.revision <= queuedWatch.revision)) return;
  queuedWatch = result;
  flushWatchUpdate();
}

// 补齐其他面板发来的新版本，并重新检查版本，避免慢回执覆盖已应用的名单。
async function receiveWatchPages(result) {
  if (result.revision <= watchRevision) return;
  const complete = await completeWatch(result);
  if (!complete.error) receiveWatchUpdate(complete);
}

// 拖动和存储提交结束后应用跨面板更新，当前选中项仍存在则保持选中。
function flushWatchUpdate() {
  if (!ready || !queuedWatch || mutating || sorter.active()) return;
  const result = queuedWatch;
  queuedWatch = undefined;
  if (result.revision <= watchRevision || !adoptWatch(result)) return;
  if (!tracked(selected)) select(result.selected ?? watch[0]?.symbol ?? '', false);
  renderWatch();
}

// 松手后提交移动并读全保存后的顺序；冲突时恢复 worker 明确返回的最新版。
async function saveOrder(move) {
  if (mutating) return;
  const current = version;
  mutating = true;
  status('watch-sort-status', '正在保存顺序…');
  const result = await completeWatch(await request('watch', { action: 'reorder', ...move }));
  mutating = false;
  if (current !== version) return;
  adoptWatch(result);
  if (!tracked(selected)) select(result.selected ?? watch[0]?.symbol ?? '', false);
  status('watch-sort-status', result.error?.message ?? '');
  if (!result.error) $('watch-sort-live').textContent = '自选顺序已保存。';
  flushWatchUpdate();
  renderWatch();
}

// 增删等待完整的持久化回执，加入旧格式已存在的代码时选中原身份。
async function changeWatch(action, item) {
  if (mutating) return;
  mutating = true;
  const current = version;
  const selection = selectionVersion;
  status('app-status', '');
  const result = await completeWatch(await request('watch', { action, item, symbol: item.symbol }));
  mutating = false;
  if (current !== version) return;
  if (result.error) {
    status(action === 'add' ? 'search-status' : 'app-status', result.error.message);
    flushWatchUpdate();
    return;
  }
  const adopted = adoptWatch(result);
  if (action === 'add') {
    closeSearch();
    if (adopted && selection === selectionVersion) select(tracked(item.symbol)?.symbol ?? item.symbol, false);
  } else {
    quotes.delete(item.symbol);
    history.delete(item.symbol);
    if (!tracked(selected)) select(result.selected ?? watch[0]?.symbol ?? '', false);
  }
  flushWatchUpdate();
  renderWatch();
  renderMatches();
}

const sorter = mountWatchDrag($('watch-list'), {
  // 保证同一面板不会并发变更自选，报价刷新无需等待。
  canStart: () => !mutating,
  onDrop: saveOrder,
  // 取消后恢复行情渲染，并应用拖动期间已保存的跨面板名单。
  onCancel: () => { flushWatchUpdate(); renderWatch(); },
  // 向读屏播报移动位置，显示中的拖动反馈由行标记承担。
  announce: (text) => { $('watch-sort-live').textContent = text; }
});
orca.plugin.on?.('desk.watchChanged', receiveWatchUpdate);
orca.plugin.on?.('desk.directoryChanged', acceptDirectoryStatus);
orca.plugin.on?.('desk.hkDirectoryChanged', acceptHkDirectoryStatus);

// 打开设置或选择不同供应商时只读取当前供应商的配置状态。
$('credentials').addEventListener('toggle', readCredentialStatus);
$('credential-provider').addEventListener('change', readCredentialStatus);
// 处理原生表单保存，避免浏览器提交表单或在地址栏带上凭据。
$('credential-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void writeCredential('save');
});
// 只有被明确点击的当前供应商凭据会被移除。
$('credential-remove').addEventListener('click', () => writeCredential('remove'));
$('search').addEventListener('submit', search);
$('search-more').addEventListener('click', loadSearchMore);
// 支持从搜索结果区通过 Escape 关闭列表并回到搜索。
$('matches').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeSearch();
});
// 用户点击关闭按钮时回到搜索输入。
$('close-matches').addEventListener('click', () => closeSearch());
// 手动刷新登记一次有限的快照轮换，历史日线仍通过原有三条通道加载。
$('refresh').addEventListener('click', () => {
  if (snapshotWatch.size) {
    manualSweep ??= Date.now();
    pollSnapshots();
  }
  void refreshWatch(true);
});
$('retry').addEventListener('click', initialize);
// 根据原生文档可见性暂停或恢复快照轮询，隐藏时清除下一次定时检查。
document.addEventListener('visibilitychange', pollSnapshots);
// 同时检测 Orca 内嵌面板是否实际显示，覆盖切走侧栏而应用窗口仍可见的情况。
const visibility = new IntersectionObserver(([entry]) => {
  inView = entry.isIntersecting && entry.intersectionRatio > 0;
  if (!inView) nextSnapshotPoll = 0;
  pollSnapshots();
});
visibility.observe(document.body);
void initialize();
