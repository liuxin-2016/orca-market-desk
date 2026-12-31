import { codeSymbol, listing } from './data.mjs';
import { hanVariants } from './han-variants.mjs';

// 维护少量经交易所核对的免密名称，始终把同名 A/H 股保留为不同记录。
const names = [
  ['XSHG:600519','贵州茅台','贵州茅台酒股份有限公司'],
  ['XHKG:00700','腾讯控股','腾讯控股有限公司 腾讯 TENCENT'],
  ['XSHG:600104','上汽集团','上海汽车集团股份有限公司 上汽'],
  ['XSHE:000002','万科A','万科企业股份有限公司 万科'],
  ['XHKG:02202','万科企业','万科企业股份有限公司 万科'],
  ['XSHE:000001','平安银行','平安银行股份有限公司'],
  ['XSHE:300750','宁德时代','宁德时代新能源科技股份有限公司'],
  ['XHKG:03750','宁德时代','宁德时代新能源科技股份有限公司'],
  ['XSHG:601318','中国平安','中国平安保险集团股份有限公司'],
  ['XHKG:02318','中国平安','中国平安保险集团股份有限公司'],
  ['XSHG:600036','招商银行','招商银行股份有限公司'],
  ['XHKG:03968','招商银行','招商银行股份有限公司'],
  ['XHKG:01810','小米集团','小米集团有限公司 小米'],
  ['XHKG:09988','阿里巴巴','阿里巴巴集团控股有限公司 阿里'],
  ['XHKG:03690','美团','美团有限公司'],
  ['XSHG:600000','浦发银行','上海浦东发展银行股份有限公司'],
  ['AAPL','苹果','苹果公司 APPLE INC'],
  ['MSFT','微软','微软公司 MICROSOFT'],
  ['NVDA','英伟达','英伟达公司 NVIDIA'],
  ['TSLA','特斯拉','特斯拉公司 TESLA'],
  ['TSM','台积电','台湾积体电路制造股份有限公司']
];

const exchanges = { SH:'XSHG', SHH:'XSHG', SSE:'XSHG', SZ:'XSHE', SHZ:'XSHE', SZSE:'XSHE', HK:'XHKG', HKEX:'XHKG', BJ:'BJSE', BSE:'BJSE' };
// 人工优先覆盖证券中常见的地区字形；其余字形使用 Unicode 单值简化映射。
const pairs = '騰腾訊讯貴贵萬万團团寧宁時时國国銀银業业證证資资華华發发電电廣广東东興兴機机網网藥药動动礦矿車车寶宝聯联滙汇匯汇臺台險险產产實实鋼钢龍龙創创馬马長长灣湾積积體体製制與与兩两個个豐丰樂乐書书於于雲云亞亚億亿僅仅從从儀仪價价眾众優优會会偉伟倫伦債债兌兑蘭兰獸兽擊击別别務务勞劳醫医號号後后嗶哔場场塊块聲声殼壳備备復复頭头奧奥妝妆學学賓宾導导爾尔幣币幫帮庫库應应廢废開开強强當当錄录態态總总戶户護护報报擬拟據据攜携數数術术權权來来極极檸柠標标樣样欖榄氣气漢汉潔洁滿满點点煉炼燒烧熱热愛爱狀状瑪玛現现瓊琼療疗盤盘碼码碩硕確确禮礼稱称竪竖簽签簡简類类約约級级紀纪納纳紐纽線线絡络維维綜综繽缤羅罗脹胀勝胜腦脑臉脸艦舰藝艺蘇苏蘋苹範范萊莱營营薩萨藍蓝蝦虾見见視视覺觉訂订認认議议譯译詩诗話话諾诺讀读謀谋謝谢貝贝財财貨货購购貸贷費费賽赛贊赞輪轮軟软輝辉達达邁迈運运進进選选遜逊遞递郵邮採采鐵铁銅铜鋁铝銷销鋒锋門门闊阔際际韋韦順顺頓顿頻频飛飞飲饮驗验魯鲁鵬鹏鷹鹰麥麦黃黄裏里裡里託托隻只虛虚廠厂沖冲';
const simplified = new Map();
const variants = Array.from(hanVariants);
for (let i = 0; i < variants.length; i += 2) simplified.set(variants[i], variants[i + 1]);
for (let i = 0; i < pairs.length; i += 2) simplified.set(pairs[i], pairs[i + 1]);

// 统一全角、空格、标点和已覆盖的繁简写法；避免把其它字形误写成同名。
export function fold(value) {
  // 逐字折叠已知的繁简对照，其余字符原样保留。
  return Array.from(String(value ?? '').normalize('NFKC').toUpperCase(), (char) => simplified.get(char) ?? char)
    .join('').replace(/[^\p{L}\p{N}]/gu, '');
}

// 按公司官方资料将明确的台积电名称和美股代码归到纽交所 ADR，数字代码继续按原市场规则解析。
export function verifiedTsm(term) {
  const query = fold(term);
  if (/^TSM(?:C|\.US)?$/i.test(term) || query === '台积电' || query === '台湾积体电路制造股份有限公司' ||
      /^TAIWANSEMICONDUCTORMANUFACTURING(?:(?:COMPANY|CO)(?:LIMITED|LTD)?)?(?:ADR|ADS)?$/.test(query)) {
    return codeResult('TSM');
  }
  return null;
}

// 识别明确的交易所前后缀和数字代码；容忍输入分隔符两边的空格，未知后缀不会当成国内证券。
export function codeLookup(term) {
  const value = term.normalize('NFKC').toUpperCase().trim();
  const pre = /^([A-Z]+)\s*[:.]?\s*(\d+)$/.exec(value);
  const post = /^(\d+)\s*\.\s*([A-Z]+)$/.exec(value);
  const knownPrefix = pre && (Object.hasOwn(exchanges, pre[1]) || ['XSHG','XSHE','XHKG','BJSE'].includes(pre[1]));
  const tag = knownPrefix ? pre[1] : post?.[2];
  if (tag) {
    const exchange = Object.hasOwn(exchanges, tag) ? exchanges[tag] : tag;
    return codeSymbol(exchange, pre?.[2] ?? post[1]) || '';
  }
  if (!/^\d+$/.test(value)) return null;
  if (value.length < 4) return codeSymbol('XHKG', value) || '';
  for (const exchange of ['XSHG', 'XSHE', 'BJSE', 'XHKG']) {
    const symbol = codeSymbol(exchange, value);
    if (symbol) return symbol;
  }
  return '';
}

// 生成一条纯目录结果；对仅凭格式识别的代码提示尚未核验上市状态。
export function codeResult(symbol) {
  const record = names.find((row) => row[0] === symbol); // 查到同代码的已核对名称时优先展示。
  return { symbol, name: record?.[1] ?? '代码待核验', type: record ? '股票' : '证券' };
}

// 匹配简称、全称及别名；按需限制名称数量，搜索分页可保留所有目录结果。
export function matchNames(term, scope, directory = names, limit = 12) {
  const query = fold(term);
  const matches = [];
  if (query.length < 2) return matches;
  for (const [symbol, name, aliases] of directory) {
    if (scope !== 'AUTO' && listing(symbol)?.exchange !== scope) continue;
    if ([name, aliases].some((value) => fold(value).includes(query))) matches.push({ symbol, name, type: '股票' }); // 任一名称字段命中即可。
    if (matches.length === limit) break;
  }
  return matches;
}

// 解析 Tushare 官方目录，按实际币种筛除非港元柜台并避免返回整张表给面板。
export function parseDirectory(payload, hongKong) {
  const { fields, items } = payload?.data ?? {};
  if (!Array.isArray(fields) || !Array.isArray(items)) return null;
  const [code, name, full, english, currency] = ['ts_code','name','fullname','enname','curr_type'].map((field) => fields.indexOf(field)); // 按字段名适配返回顺序。
  if (code < 0 || name < 0 || (hongKong && currency < 0)) return null;
  const rows = [];
  for (const row of items) {
    if (!Array.isArray(row) || typeof row[code] !== 'string' || typeof row[name] !== 'string' || !row[name].trim()) continue;
    if (hongKong ? row[currency] !== 'HKD' : row[currency] && !['CNY','RMB'].includes(row[currency])) continue;
    const symbol = codeLookup(row[code], 'AUTO');
    if (!symbol || (listing(symbol).exchange === 'XHKG') !== hongKong) continue;
    rows.push([symbol, row[name], [row[full], row[english]].join(' ')]);
  }
  return rows;
}
