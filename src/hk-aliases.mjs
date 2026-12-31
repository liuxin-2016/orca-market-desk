// 人工维护的港股常用中英文名。一行一个港元柜台，竖线后可填写多个品牌或全称。
const aliases = `
00001|长和|长江和记实业|CK Hutchison Holdings
00002|中电控股|CLP Holdings
00003|香港中华煤气|煤气公司|Hong Kong and China Gas|Towngas
00004|九龙仓集团|Wharf Holdings
00005|汇丰控股|汇丰银行|HSBC Holdings|HSBC
00006|电能实业|Power Assets Holdings
00008|电讯盈科|PCCW
00011|恒生银行|Hang Seng Bank
00012|恒基地产|Henderson Land Development
00016|新鸿基地产|Sun Hung Kai Properties
00017|新世界发展|New World Development
00019|太古股份公司A|太古股份|Swire Pacific A
00020|商汤|商汤科技|SenseTime
00023|东亚银行|Bank of East Asia
00027|银河娱乐|Galaxy Entertainment
00034|九龙建业|Kowloon Development
00038|第一拖拉机股份|一拖股份|First Tractor
00066|港铁公司|香港铁路|港铁|MTR Corporation|MTR
00083|信和置业|Sino Land
00101|恒隆地产|Hang Lung Properties
00135|昆仑能源|Kunlun Energy
00144|招商局港口|China Merchants Port
00151|中国旺旺|Want Want China
00168|青岛啤酒股份|青岛啤酒|Tsingtao Brewery
00175|吉利汽车|Geely Automobile
00177|江苏宁沪高速公路|宁沪高速|Jiangsu Expressway
00179|德昌电机控股|Johnson Electric
00241|阿里健康|Alibaba Health|Ali Health
00267|中信股份|CITIC Limited
00288|万洲国际|WH Group
00291|华润啤酒|China Resources Beer
00300|美的集团|Midea Group
00303|伟易达|VTech Holdings|VTech
00316|东方海外国际|Orient Overseas International|OOIL
00322|康师傅控股|Tingyi
00323|马鞍山钢铁股份|马钢股份|Maanshan Iron and Steel
00341|大家乐集团|大家乐|Cafe de Coral|Café de Coral Holdings
00345|维他奶国际|维他奶|Vitasoy International
00358|江西铜业股份|江西铜业|Jiangxi Copper
00363|上海实业控股|Shanghai Industrial Holdings
00384|中国燃气|China Gas Holdings
00386|中国石油化工股份|中国石化|Sinopec
00388|香港交易所|香港交易及结算所有限公司|香港联交所|港交所|Hong Kong Exchanges and Clearing|HKEX
00390|中国中铁|China Railway Group
00489|东风集团股份|东风集团|Dongfeng Motor Group
00522|ASMPT|ASM Pacific Technology|先进半导体设备
00548|深圳高速公路股份|深高速|Shenzhen Expressway
00576|浙江沪杭甬|Zhejiang Expressway
00669|创科实业|Techtronic Industries|TTI
00688|中国海外发展|中海地产|China Overseas Land and Investment
00696|中国民航信息网络|中航信|TravelSky Technology
00700|腾讯控股|腾讯|腾讯控股有限公司|Tencent Holdings|Tencent
00728|中国电信|China Telecom
00753|中国国航|Air China
00762|中国联通|China Unicom
00763|中兴通讯|ZTE Corporation|ZTE
00836|华润电力|China Resources Power
00857|中国石油股份|中国石油|PetroChina
00883|中国海洋石油|中国海油|中海油|CNOOC
00914|海螺水泥|Anhui Conch Cement
00939|建设银行|中国建设银行|China Construction Bank
00941|中国移动|China Mobile
00960|龙湖集团|Longfor Group
00968|信义光能|Xinyi Solar
00981|中芯国际|SMIC|Semiconductor Manufacturing International Corporation
00992|联想集团|Lenovo Group
01024|快手|快手科技|Kuaishou Technology
01038|长江基建集团|长江基建|CK Infrastructure
01044|恒安国际|Hengan International
01088|中国神华|China Shenhua Energy
01093|石药集团|CSPC Pharmaceutical
01099|国药控股|Sinopharm Group
01109|华润置地|China Resources Land
01113|长实集团|CK Asset Holdings
01128|永利澳门|Wynn Macau
01157|中联重科|Zoomlion
01171|兖矿能源|Yankuang Energy
01177|中国生物制药|Sino Biopharmaceutical
01211|比亚迪股份|比亚迪|BYD Company
01299|友邦保险|AIA Group
01336|新华保险|New China Life Insurance
01398|工商银行|中国工商银行|Industrial and Commercial Bank of China|ICBC
01658|邮储银行|中国邮政储蓄银行|Postal Savings Bank of China
01787|山东黄金|Shandong Gold Mining
01810|小米集团|小米|小米集团有限公司|Xiaomi Corporation|Xiaomi
01876|百威亚太|Budweiser Brewing Company APAC
01898|中煤能源|China Coal Energy
01919|中远海控|COSCO Shipping Holdings
01928|金沙中国|Sands China
01929|周大福|Chow Tai Fook Jewellery
01972|太古地产|Swire Properties
01988|民生银行|中国民生银行|China Minsheng Banking
02015|理想汽车|理想|Li Auto
02020|安踏体育|安踏|ANTA Sports
02202|万科企业|万科|China Vanke|Vanke
02269|药明生物|WuXi Biologics
02313|申洲国际|Shenzhou International
02318|中国平安|平安保险|中国平安保险集团|Ping An Insurance
02319|蒙牛乳业|China Mengniu Dairy
02328|中国财险|中国人民财产保险|PICC Property and Casualty
02331|李宁|Li Ning
02333|长城汽车|Great Wall Motor
02382|舜宇光学科技|舜宇光学|Sunny Optical Technology
02562|九源基因|Jiuyuan Gene
02601|中国太保|中国太平洋保险|China Pacific Insurance
02628|中国人寿|China Life Insurance
02800|盈富基金|Tracker Fund of Hong Kong|TraHK
02828|恒生中国企业|恒生中国企业指数ETF|Hang Seng China Enterprises Index ETF
02899|紫金矿业|Zijin Mining
03033|南方恒生科技|CSOP Hang Seng TECH Index ETF
03067|安硕恒生科技|iShares Hang Seng TECH ETF
03690|美团|Meituan
03750|宁德时代|Contemporary Amperex Technology|CATL
03800|协鑫科技|GCL Technology
03808|中国重汽|Sinotruk Hong Kong
03968|招商银行|China Merchants Bank
03988|中国银行|Bank of China
06030|中信证券|CITIC Securities
06060|众安在线|众安保险|ZhongAn Online
06160|百济神州|BeOne Medicines|BeiGene
06618|京东健康|JD Health
06690|海尔智家|Haier Smart Home
06862|海底捞|Haidilao
09618|京东集团|京东|JD.com
09626|哔哩哔哩|哔站|Bilibili
09868|小鹏汽车|小鹏|XPeng
09888|百度集团|百度|Baidu
09961|携程集团|携程|Trip.com Group
09988|阿里巴巴|阿里|阿里巴巴集团控股有限公司|Alibaba Group Holding|Alibaba
09992|泡泡玛特|Pop Mart
09999|网易|NetEase
`;

// 将便于编辑的简表转为共用名称索引和免网络种子；种子不代替目录核验。
export function loadHkAliases() {
  const names = new Map();
  const seed = [];
  for (const line of aliases.trim().split('\n')) {
    const [code, display, ...other] = line.split('|');
    const symbol = 'XHKG:' + code;
    names.set(symbol, [display, ...other]);
    const isFund = ['02800', '02828', '03033', '03067'].includes(code);
    seed.push([symbol, display, isFund ? 'ETF' : '股票', 'HKEX', display]);
  }
  return { names, seed };
}
