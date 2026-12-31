import { listing, normalizeUsCode } from './data.mjs';
import { codeResult, fold, matchNames } from './search.mjs';

const venueTags = new Map([
  ['US', 'US'], ['NASDAQ', 'NASDAQ'], ['XNAS', 'NASDAQ'], ['NYSE', 'NYSE'], ['XNYS', 'NYSE'],
  ['AMEX', 'AMEX'], ['NYSEAMERICAN', 'AMEX'], ['XASE', 'AMEX'], ['ARCA', 'ARCA'], ['NYSEARCA', 'ARCA'],
  ['ARCX', 'ARCA'], ['CBOE', 'CBOE'], ['BATS', 'CBOE'], ['IEX', 'IEX']
]);
const returnRows = 12;
const corporateEnds = /\b(?:corporation|corp|incorporated|inc|limited|ltd|plc|company|co|holdings|group|trust)\b/gi;
const shareWords = /\b(?:common|ordinary|capital|voting|non-voting) (?:share|stock)s?\b|\bclass [a-z]\b/gi;

// 提取可识别的美股前缀、.US 或类别股；名称仍参与目录检索，避免把英文简称直接当代码。
export function parseUsTerm(term) {
  const normalized = term.normalize('NFKC').trim().toUpperCase();
  const prefix = /^([A-Z ]+)\s*:\s*(\S+)$/.exec(normalized);
  const venue = prefix ? venueTags.get(prefix[1].replaceAll(' ', '')) : null;
  if (prefix && !venue) return null;
  const symbol = normalizeUsCode(prefix?.[2] ?? normalized);
  return symbol ? { symbol, venue: venue ?? 'US', explicit: Boolean(prefix || normalized.endsWith('.US')),
    suggest: Boolean(prefix || normalized.endsWith('.US') || /^[A-Z][A-Z0-9.-]{0,7}$/.test(term)) } : null;
}

// 去掉常见法定后缀，保留全称并另外索引容易输入的公司简称。
function englishShort(name) {
  return name.split(' - ')[0].replace(shareWords, ' ').replace(corporateEnds, ' ').trim();
}

// 混输机械性中文后缀时，保留字母代码或英文名字作为候选；中文内容本身仍独立匹配。
function hybridText(term) {
  const value = term.replace(/\s*(?:股份有限公司|有限公司|控股公司|公司|股票|美股|基金|存托凭证|存託憑證|集團|集团)$/iu, '').trim();
  return /^[A-Z0-9][A-Z0-9. &'’-]*$/i.test(value) && value.length >= 2 ? value : '';
}

// 用规范身份合并同一美股类别，不影响 A 股和 H 股的独立交易所身份。
export function searchIdentity(symbol) {
  const market = listing(symbol);
  return market?.exchange === 'US' ? market.code : symbol;
}

// 定义精确名称、前缀及长名中的非连续单词召回，低分匹配排在精确代码之后。
function nameScore(value, wanted, tokens) {
  if (value.folded === wanted) return 700;
  if (value.folded.startsWith(wanted)) return 540;
  if (value.folded.includes(wanted)) return 430;
  // 英文 ETF 名中的 U.S.、发行商前缀等可分隔词语，仍允许主要关键词全部命中。
  if (tokens.length > 1 && tokens.every((token) => value.folded.includes(token))) return 320;
  return 0;
}

// 预计算一只证券可匹配的名称字段，并区分公司展示名与编制索引用的简称。
function indexedName(value) {
  const codes = new Set(Array.from(value.toUpperCase().matchAll(/[A-Z0-9]+(?:[.-][A-Z0-9]+)*/g), foldToken));
  return { folded: fold(value), codes };
}

// 标识人工译名，中文搜索命中时优先展示，英文全称仍随回执提供。
function hasChinese(value) {
  return /\p{Script=Han}/u.test(value);
}

// 目录切换时才重建内存索引，查询只遍历紧凑字段，不在每次输入时重新折叠万只证券。
export function createDirectoryIndex() {
  let indexedRows;
  let records;
  let known;

  // 更新按代码查询的映射和名称索引；港股保留供应商中文显示名，同时索引英文与人工别名。
  function update(directory) {
    if (directory.rows === indexedRows) return;
    indexedRows = directory.rows;
    records = [];
    known = new Map();
    for (const [symbol, englishName, type, venue, displayName] of indexedRows) {
      const aliases = directory.aliases.get(symbol) ?? [];
      const names = new Set([englishName, englishShort(englishName), ...aliases]);
      if (displayName) names.add(displayName);
      const localName = displayName ?? aliases.find(hasChinese);
      const values = Array.from(names, indexedName);
      const record = { symbol, englishName, type, venue, localName, values, foldedCode: fold(symbol) };
      records.push(record);
      known.set(symbol, record);
    }
  }

  // 为中英文名称及无歧义交易所代码计算优先级；本地全量目录不依赖远程点查。
  function search(term, directory, parsed = parseUsTerm(term)) {
    update(directory);
    const chinese = hasChinese(term);
    const hybrid = chinese ? hybridText(term) : '';
    const code = parsed?.symbol ?? normalizeUsCode(hybrid);
    const query = fold(parsed?.explicit ? parsed.symbol : hybrid || term);
    const tokens = Array.from((hybrid || term).matchAll(/[A-Z0-9]{2,}/gi), foldToken);
    const exact = known.has(code);
    const category = ['ETF', 'ADR'].includes(query);
    const hits = [];
    for (const record of records) {
      if (parsed?.venue && parsed.venue !== 'US' && record.venue !== parsed.venue && directory.status.official) continue;
      if (hybrid && exact && record.symbol !== code) continue;
      let score = record.symbol === code ? 1000 : 0;
      if (category && !parsed?.explicit && record.type === query) score = Math.max(score, 700);
      else if (!parsed?.explicit && query.length >= 2 && !category) {
        if (record.foldedCode.startsWith(query)) score = Math.max(score, 580);
        for (const name of record.values) {
          // 已存在的代码只匹配证券名字里的完整词，避免把 SGOV 拼到 U.S. Government 等无关词边界。
          if (!exact || name.codes.has(query)) score = Math.max(score, nameScore(name, query, tokens));
        }
      }
      if (score) hits.push({ item: itemFrom(record, chinese, directory.status.official), score });
    }
    return hits;
  }

  // 查找确定代码对应的目录记录；全量目录缺少的旧自选不作为普通搜索候选。
  function find(symbol, directory, preferChinese = false) {
    update(directory);
    const record = known.get(symbol);
    return record ? itemFrom(record, preferChinese, directory.status.official) : null;
  }

  return { search, find };
}

// 从英文查询中取出已分词的安全匹配键。
function foldToken(match) { return fold(match[0]); }

// 生成面板小回执，代码搜索可优先显示目录保留的中文短名，离线种子明确标记未核验。
function itemFrom(record, chinese, official) {
  return { symbol: record.symbol, name: (chinese && record.localName) || record.englishName, type: record.type,
    venue: record.venue, verified: official };
}

// 制作候选列表，保留 A/H 的原始输入规则；合并时优先信任全量目录和精确代码命中。
export function rankedResults(term, directory, index, watch, feeds, parsed = parseUsTerm(term), hk, hkIndex) {
  const ranked = new Map();
  const wantChinese = hasChinese(term);
  const query = fold(term);
  for (const { item, score } of index.search(term, directory, parsed)) setRank(ranked, item, score);
  if (!parsed?.explicit) {
    if (hk) for (const { item, score } of hkIndex.search(term, hk, null)) setRank(ranked, item, score);
    for (const item of matchNames(term, 'AUTO', undefined, Infinity)) {
      const market = listing(item.symbol);
      if (market.exchange !== 'US' && !(market.exchange === 'XHKG' && hk)) setRank(ranked, item, 700);
    }
    for (const item of watch) {
      if (!listing(item.symbol) || !query) continue;
      const market = listing(item.symbol);
      const score = fold(item.name) === query ? 690 : Math.max(
        fold(item.name).includes(query) ? 460 : 0,
        market.code === parsed?.symbol ? 1000 : fold(market.code).startsWith(query) ? 570 : 0);
      if (!score) continue;
      if (market.exchange === 'XHKG' && hk) {
        const current = hkIndex.find(item.symbol, hk, true);
        if (current || !hk.status.official) setRank(ranked, current ?? { ...item, verified: false }, score);
      } else {
        const verified = market.exchange === 'US' ? index.find(market.code, directory, wantChinese) : item;
        if (verified || !directory.status.official) setRank(ranked, verified ?? { ...item, verified: false }, score);
      }
    }
  }
  for (const result of feeds) {
    for (const item of result.data ?? []) {
      const market = listing(item.symbol);
      if (!market) continue;
      if (market.exchange === 'US') {
        const verified = index.find(market.code, directory, wantChinese);
        if (directory.status.official && !verified) continue;
        if (parsed?.explicit && market.code !== parsed.symbol) continue;
        const known = verified?.verified ? verified : { ...item, symbol: market.code, venue: verified?.venue, verified: true };
        setRank(ranked, known, market.code === parsed?.symbol ? 1000 : 380);
      } else if (!parsed?.explicit) {
        if (market.exchange === 'XHKG' && hk) {
          const current = hkIndex.find(item.symbol, hk, true);
          if (current || !hk.status.official) setRank(ranked, current?.verified ? current : { ...item, verified: true }, 710);
        } else setRank(ranked, item, 440);
      }
    }
  }
  // 没有全量目录时，明确输入的代码可作为候选；全量目录已有结论时避免虚构占位。
  if (!ranked.size && !directory.status.official && parsed?.suggest) {
    setRank(ranked, { ...codeResult(parsed.symbol), verified: false }, 1000);
  }
  return Array.from(ranked.values()).sort(compareRank).map(rankedItem);
}

// 保留同一证券的最高相关分；同分时用经过核验的候选覆盖临时种子。
function setRank(ranked, item, score) {
  const id = searchIdentity(item.symbol);
  const previous = ranked.get(id);
  if (!previous || score > previous.score || (score === previous.score && item.verified && previous.item.verified === false)) {
    ranked.set(id, { item, score });
  }
}

// 相关度相同时依次显示 A 股、港股和美股；同市场按代码稳定排序，不影响精确代码优先。
function compareRank(a, b) {
  return b.score - a.score || venueOrder(a.item.symbol) - venueOrder(b.item.symbol) ||
    a.item.symbol.localeCompare(b.item.symbol, 'en');
}

// 同名 A/H/ADR 保留不同市场身份，平分时先显示当地挂牌证券。
function venueOrder(symbol) {
  if (symbol.startsWith('XHKG:')) return 1;
  return symbol.includes(':') ? 0 : 2;
}

// 将排序记录还原为面板结果。
function rankedItem(record) { return record.item; }

// 每次新搜索分配短期分页凭证，后续分页仍使用同一列表，即使后台目录刚刚更新。
export function createSearchPages() {
  const pages = new Map();
  let serial = 0;

  // 保留两地目录状态和最初排序，限制 worker 中占用的历史列表数量。
  function add(data, notice, status, hkStatus) {
    serial += 1;
    pages.set(serial, { data, notice, status, hkStatus });
    if (pages.size > 6) pages.delete(pages.keys().next().value);
    return page(serial, 0);
  }

  // 只接受固定页长形成的页偏移，返回同一查询的来源状态，并在尾页省略下一页。
  function page(id, offset) {
    const saved = pages.get(id);
    if (!saved || !Number.isSafeInteger(offset) || offset < 0 || offset % returnRows !== 0 || (offset && offset >= saved.data.length)) return null;
    const end = offset + returnRows;
    return { data: saved.data.slice(offset, end), notice: saved.notice, status: saved.status, hkStatus: saved.hkStatus, total: saved.data.length,
      next: end < saved.data.length ? { id, offset: end } : null };
  }

  return { add, page };
}
