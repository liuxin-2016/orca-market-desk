// 自维护的常见译名、品牌及基金简称。一行一只证券，中文可用顿号分隔，英文可用竖线分隔。
// 顺序仅用于维护分类；纽约证券代码采用点号。不从行情网站复制或分发全量目录。
const aliases = `
AAPL 苹果、苹果公司|Apple
MSFT 微软|Microsoft
NVDA 英伟达、辉达|Nvidia
AMZN 亚马逊|Amazon
GOOGL 谷歌、字母表公司|Google|Alphabet
GOOG 谷歌、字母表公司|Google|Alphabet
META 元宇宙平台、脸书、脸书母公司|Facebook|Meta Platforms
TSLA 特斯拉|Tesla
AVGO 博通|Broadcom
ORCL 甲骨文|Oracle
AMD 超威半导体、超微半导体|Advanced Micro Devices
INTC 英特尔|Intel
QCOM 高通|Qualcomm
MU 美光科技、美光|Micron
TXN 德州仪器|Texas Instruments
ADI 亚德诺、模拟器件|Analog Devices
ARM 安谋|Arm Holdings
ASML 阿斯麦、艾司摩尔|ASML Holding
TSM 台积电、台湾积体电路、台湾积体电路制造股份有限公司|TSMC|Taiwan Semiconductor Manufacturing
UMC 联华电子、联电|United Microelectronics
AMAT 应用材料|Applied Materials
LRCX 泛林集团、拉姆研究|Lam Research
KLAC 科磊、科雷|KLA Corporation
MRVL 美满电子、迈威尔|Marvell
ON 安森美|ON Semiconductor
NXPI 恩智浦|NXP Semiconductors
MCHP 微芯科技|Microchip Technology
SMCI 超微电脑、美超微|Super Micro Computer
IBM 国际商业机器、蓝色巨人|International Business Machines
DELL 戴尔科技、戴尔|Dell Technologies
HPQ 惠普|HP Inc
HPE 慧与|Hewlett Packard Enterprise
CSCO 思科|Cisco
ANET 阿里斯塔网络|Arista Networks
ACN 埃森哲|Accenture
CRM 赛富时|Salesforce
NOW 赛维斯诺|ServiceNow
ADBE 奥多比、爱多比|Adobe
INTU 直觉软件、财捷|Intuit
SNOW 雪花公司、雪花数据库|Snowflake
PLTR 帕兰提尔、帕兰泰尔|Palantir
CRWD 众击、克劳德斯特莱克|CrowdStrike
PANW 帕洛阿尔托网络|Palo Alto Networks
FTNT 飞塔|Fortinet
NET 云耀网络|Cloudflare
DDOG 数据狗|Datadog
MDB 芒果数据库|MongoDB
TEAM 阿特拉斯软件|Atlassian
GTLB 极狐、吉特实验室|GitLab
GDDY 威域网|GoDaddy
ZM 赞姆视频、视频会议|Zoom Communications
DOCU 多库签、电子签名|DocuSign
DBX 网盘多宝箱|Dropbox
SHOP 肖皮法、购物平台|Shopify
U 优尼蒂|Unity Software
RBLX 罗布乐思|Roblox
EA 电子艺界、美商艺电|Electronic Arts
TTWO 两下互动、二擎互动|Take-Two
NFLX 奈飞、网飞|Netflix
DIS 迪士尼|Disney
SPOT 声田|Spotify
WBD 华纳兄弟探索|Warner Bros Discovery
CMCSA 康卡斯特|Comcast
ROKU 罗库|Roku
T 美国电话电报|AT&T
VZ 威瑞森、威讯|Verizon
TMUS 美国移动、特移动|T-Mobile
COST 好市多、好事多、开市客、科斯科|Costco Wholesale
WMT 沃尔玛|Walmart
TGT 塔吉特、目标百货|Target
HD 家得宝|Home Depot
LOW 劳氏|Lowe’s
TJX 塔吉艾克斯|TJX Companies
M 梅西百货|Macy’s
KR 克罗格、克罗格超市|Kroger
SBUX 星巴克|Starbucks
MCD 麦当劳|McDonald’s
YUM 百胜餐饮|Yum Brands
YUMC 百胜中国|Yum China
CMG 奇波雷墨西哥烧烤|Chipotle
KO 可口可乐|Coca-Cola
PEP 百事可乐、百事公司|PepsiCo
MNST 怪兽饮料|Monster Beverage
PG 宝洁|Procter & Gamble
CL 高露洁棕榄、高露洁|Colgate-Palmolive
KMB 金佰利|Kimberly-Clark
KHC 卡夫亨氏|Kraft Heinz
MDLZ 亿滋国际|Mondelez
GIS 通用磨坊|General Mills
NKE 耐克|Nike
LULU 露露乐檬、露露柠檬|Lululemon
DECK 德克斯户外|Deckers Outdoor
EL 雅诗兰黛|Estée Lauder
ULTA 优塔美妆|Ulta Beauty
RL 拉夫劳伦|Ralph Lauren
TPR 泰佩思琦|Tapestry
BKNG 缤客、订房控股|Booking Holdings
ABNB 爱彼迎|Airbnb
EXPE 亿客行、智游网|Expedia
UBER 优步|Uber
LYFT 来福车|Lyft
DASH 多尔达什|DoorDash
MAR 万豪国际|Marriott
HLT 希尔顿|Hilton
RCL 皇家加勒比|Royal Caribbean
CCL 嘉年华邮轮|Carnival
NCLH 挪威邮轮|Norwegian Cruise Line
DAL 达美航空|Delta Air Lines
UAL 联合航空、美联航|United Airlines
AAL 美国航空、美航|American Airlines
LUV 西南航空|Southwest Airlines
BA 波音|Boeing
GE 通用电气、通用航空航天|GE Aerospace
GEV 通用电气维诺瓦|GE Vernova
RTX 雷神科技、雷神|Raytheon
LMT 洛克希德马丁|Lockheed Martin
NOC 诺斯罗普格鲁曼|Northrop Grumman
GD 通用动力|General Dynamics
CAT 卡特彼勒|Caterpillar
DE 约翰迪尔、迪尔|Deere
MMM 明尼苏达矿业制造|3M
HON 霍尼韦尔|Honeywell
UPS 联合包裹|United Parcel Service
FDX 联邦快递|FedEx
UNP 联合太平洋|Union Pacific
CSX 西思艾克斯铁路|CSX
WM 废物管理、美国废物管理|Waste Management
RSG 共和服务|Republic Services
F 福特汽车、福特|Ford Motor
GM 通用汽车|General Motors
RIVN 里维安|Rivian
LCID 路西德|Lucid Group
TM 丰田汽车、丰田|Toyota Motor
HMC 本田汽车、本田|Honda Motor
BRK.A 伯克希尔、伯克希尔哈撒韦、巴菲特、波克夏|Berkshire Hathaway
BRK.B 伯克希尔、伯克希尔哈撒韦、巴菲特、波克夏|Berkshire Hathaway
JPM 摩根大通、小摩|JPMorgan Chase
BAC 美国银行、美银|Bank of America
WFC 富国银行|Wells Fargo
C 花旗集团、花旗银行、花旗|Citigroup
GS 高盛|Goldman Sachs
MS 摩根士丹利、大摩|Morgan Stanley
SCHW 嘉信理财|Charles Schwab
BLK 贝莱德|BlackRock
BX 黑石集团|Blackstone
KKR 科尔伯格克拉维斯罗伯茨|KKR
APO 阿波罗全球管理|Apollo Global
V 维萨、威士、维萨卡|Visa
MA 万事达、万事达卡|Mastercard
AXP 美国运通|American Express
PYPL 贝宝|PayPal
XYZ 布洛克、方块支付|Block|Square
HOOD 罗宾汉|Robinhood
COIN 币库|Coinbase
MSTR 微策略|MicroStrategy|Strategy
CME 芝商所、芝加哥商品交易所|CME Group
ICE 洲际交易所|Intercontinental Exchange
SPGI 标普全球|S&P Global
MCO 穆迪|Moody’s
RLI 雷利保险|RLI Corp
PGR 前进保险、进步保险|Progressive
AIG 美国国际集团|American International Group
CB 安达保险|Chubb
TRV 旅行者保险|Travelers
ALL 好事达保险|Allstate
UNH 联合健康|UnitedHealth
LLY 礼来|Eli Lilly
NVO 诺和诺德|Novo Nordisk
JNJ 强生|Johnson & Johnson
PFE 辉瑞|Pfizer
MRK 默克、默沙东|Merck
ABBV 艾伯维|AbbVie
ABT 雅培|Abbott
AMGN 安进|Amgen
GILD 吉利德|Gilead
BMY 百时美施贵宝|Bristol Myers Squibb
MRNA 莫德纳|Moderna
VRTX 福泰制药|Vertex Pharmaceuticals
REGN 再生元|Regeneron
TMO 赛默飞世尔|Thermo Fisher
DHR 丹纳赫|Danaher
SYK 史赛克|Stryker
MDT 美敦力|Medtronic
ISRG 直觉外科、达芬奇手术机器人|Intuitive Surgical
BSX 波士顿科学|Boston Scientific
CVS 西维斯健康|CVS Health
CI 信诺|Cigna
HUM 哈门那|Humana
XOM 埃克森美孚、埃克森|Exxon Mobil
CVX 雪佛龙|Chevron
COP 康菲石油|ConocoPhillips
OXY 西方石油|Occidental Petroleum
SLB 斯伦贝谢|Schlumberger
HAL 哈里伯顿|Halliburton
MPC 马拉松石油、马拉松炼油|Marathon Petroleum
MUSA 墨菲美国、墨菲石油零售|Murphy USA
PSX 菲利普斯六十六|Phillips 66
VLO 瓦莱罗能源|Valero
SHEL 壳牌|Shell
BP 英国石油|BP
TTE 道达尔、道达尔能源|TotalEnergies
FCX 自由港迈克墨伦、自由港铜矿|Freeport-McMoRan
NEM 纽蒙特矿业、纽蒙特|Newmont
AEM 阿格尼科鹰矿|Agnico Eagle
BHP 必和必拓|BHP Group
RIO 力拓|Rio Tinto
VALE 淡水河谷|Vale
AA 美国铝业、美铝|Alcoa
LIN 林德集团|Linde
SHW 宣伟|Sherwin-Williams
TGLS 泰克诺玻璃|Tecnoglass
NEE 新纪元能源、下一代能源|NextEra Energy
DUK 杜克能源|Duke Energy
SO 南方电力|Southern Company
CEG 星座能源|Constellation Energy
VST 维斯特拉|Vistra
PLD 普洛斯|Prologis
AMT 美国电塔|American Tower
EQIX 益阔|Equinix
O 房地产收入、房地产收益|Realty Income
BABA 阿里巴巴、阿里|Alibaba
JD 京东|JD.com
PDD 拼多多、拼多多控股|PDD Holdings|Temu
BIDU 百度|Baidu
NTES 网易|NetEase
TME 腾讯音乐|Tencent Music
TCOM 携程、携程集团|Trip.com
BEKE 贝壳找房、贝壳|KE Holdings
BILI 哔哩哔哩、哔站|Bilibili
IQ 爱奇艺|iQIYI
WB 微博|Weibo
ZH 知乎|Zhihu
VIPS 唯品会|Vipshop
FUTU 富途|Futu
TIGR 老虎证券|UP Fintech
NIO 蔚来|NIO
XPEV 小鹏汽车、小鹏|XPeng
LI 理想汽车|Li Auto
YMM 满帮|Full Truck Alliance
ZTO 中通快递|ZTO Express
HTHT 华住集团、华住|H World Group
EDU 新东方|New Oriental
TAL 好未来、学而思|TAL Education
GOTU 高途|Gaotu
BZ 看准、老板直聘|Kanzhun|BOSS Zhipin
INFY 印孚瑟斯|Infosys
IBN 印度工业信贷投资银行|ICICI Bank
HDB 印度住房开发金融银行|HDFC Bank
SE 冬海集团、虾皮母公司|Sea Limited
GRAB 格拉布、东南亚网约车|Grab
CPNG 酷澎|Coupang
MELI 美客多|MercadoLibre
NU 努银行、巴西数字银行|Nu Holdings|Nubank
SAP 思爱普|SAP
SNY 赛诺菲|Sanofi
AZN 阿斯利康|AstraZeneca
GSK 葛兰素史克|GSK
SONY 索尼|Sony Group
SPY 标普500、标普五百、标准普尔500、蜘蛛标普500|SPDR S&P 500 ETF Trust
VOO 标普500、标普五百、先锋标普500|Vanguard S&P 500 ETF
IVV 标普500、标普五百、安硕标普500|iShares Core S&P 500 ETF
SPYM 标普500、道富标普500|State Street SPDR Portfolio S&P 500 ETF
QQQ 纳指100、纳斯达克100、纳指一百、纳斯达克一百、纳指ETF|Invesco QQQ
QQQM 纳指100、纳斯达克100、迷你纳指|Invesco Nasdaq 100 ETF
DIA 道琼斯指数、道指|SPDR Dow Jones Industrial Average
IWM 罗素2000、罗素两千、美国小盘股|iShares Russell 2000
IWO 罗素2000成长股|iShares Russell 2000 Growth
IWN 罗素2000价值股|iShares Russell 2000 Value
AVUV 美国小盘价值、美国小盘价值ETF|Avantis Small Cap|Avantis U.S. Small Cap Value ETF
AVDV 国际小盘价值|Avantis International Small Cap Value
VBR 先锋小盘价值、美国小盘价值|Vanguard Small-Cap Value
VTI 美国全市场、先锋美国全市场|Vanguard Total Stock Market
ITOT 美国全市场、安硕美国全市场|iShares Core S&P Total U.S. Stock Market
VT 全球股票、全球全市场|Vanguard Total World Stock
VXUS 全球除美国、美国以外股票|Vanguard Total International Stock
VEA 发达市场、发达国家股票|Vanguard FTSE Developed Markets
VWO 新兴市场、先锋新兴市场|Vanguard FTSE Emerging Markets
EEM 新兴市场、安硕新兴市场|iShares MSCI Emerging Markets
IEMG 新兴市场、核心新兴市场|iShares Core MSCI Emerging Markets
EWJ 日本股票、日本指数|iShares MSCI Japan
FXI 中国大盘股|iShares China Large-Cap
KWEB 中概互联网、中国互联网|KraneShares CSI China Internet
CQQQ 中国科技、中概科技|Invesco China Technology
MCHI 中国指数、明晟中国|iShares MSCI China
EWT 台湾指数|iShares MSCI Taiwan
SCHD 美国高股息、施瓦布股息|Schwab U.S. Dividend Equity
VIG 股息增长、先锋股息增长|Vanguard Dividend Appreciation
VYM 高股息、先锋高股息|Vanguard High Dividend Yield
DGRO 股息增长、安硕股息增长|iShares Core Dividend Growth
JEPI 摩根大通股票溢价收益、美股备兑|JPMorgan Equity Premium Income
JEPQ 摩根大通纳斯达克股票溢价收益、纳指备兑|JPMorgan Nasdaq Equity Premium Income ETF
VUG 美股成长、先锋成长股|Vanguard Growth
VTV 美股价值、先锋价值股|Vanguard Value
VO 美国中盘股|Vanguard Mid-Cap
VB 美国小盘股|Vanguard Small-Cap
RSP 等权标普500、标普500等权|Invesco S&P 500 Equal Weight
ARKK 方舟创新、木头姐旗舰|ARK Innovation
SOXX 半导体ETF、安硕半导体|iShares Semiconductor
SMH 半导体ETF、范达半导体|VanEck Semiconductor
XLK 科技板块|Technology Select Sector SPDR
XLF 金融板块|Financial Select Sector SPDR
XLE 能源板块|Energy Select Sector SPDR
XLV 公共医疗板块、医疗板块|Health Care Select Sector SPDR
XLY 可选消费、非必需消费|Consumer Discretionary Select Sector SPDR
XLP 必需消费、消费必需品|Consumer Staples Select Sector SPDR
XLI 工业板块|Industrial Select Sector SPDR
XLC 通信服务板块|Communication Services Select Sector SPDR
XLU 公用事业板块|Utilities Select Sector SPDR
XLB 原材料板块|Materials Select Sector SPDR
XLRE 房地产板块|Real Estate Select Sector SPDR
VNQ 房地产信托基金、先锋房地产|Vanguard Real Estate
BND 美国总债券、先锋总债市|Vanguard Total Bond Market
AGG 美国综合债券、安硕总债市|iShares Core U.S. Aggregate Bond
SGOV 超短期美债、零至三个月美债、超短美债|iShares 0-3 Month Treasury Bond ETF
BIL 短期美债、一至三个月美债|SPDR Bloomberg 1-3 Month T-Bill
SHV 短期美债、一年期以下美债|iShares Short Treasury Bond
SHY 短期美债、一至三年美债|iShares 1-3 Year Treasury Bond
IEF 中期美债、七至十年美债|iShares 7-10 Year Treasury Bond
TLT 长期美债、二十年期美债|iShares 20+ Year Treasury Bond
GOVT 美国国债全市场|iShares U.S. Treasury Bond
EDV 长期国债、延长久期国债|Vanguard Extended Duration Treasury
TIP 通胀保值债券|iShares TIPS Bond
LQD 投资级公司债|iShares iBoxx Investment Grade Corporate Bond
HYG 高收益公司债、垃圾债券|iShares iBoxx High Yield Corporate Bond
MUB 美国市政债、市政债券|iShares National Muni Bond
GLD 黄金ETF、道富黄金|SPDR Gold Shares
IAU 黄金ETF、安硕黄金|iShares Gold Trust
GLDM 黄金ETF、迷你黄金|SPDR Gold MiniShares
SLV 白银ETF|iShares Silver Trust
GDX 黄金矿业、金矿股|VanEck Gold Miners
USO 美国原油、原油ETF|United States Oil Fund
UNG 美国天然气、天然气ETF|United States Natural Gas
IBIT 比特币现货、贝莱德比特币|iShares Bitcoin Trust
FBTC 比特币现货、富达比特币|Fidelity Wise Origin Bitcoin
GBTC 灰度比特币|Grayscale Bitcoin Trust
ETHA 以太坊现货、贝莱德以太坊|iShares Ethereum Trust
TQQQ 纳指三倍做多、三倍做多纳指|ProShares UltraPro QQQ
SQQQ 纳指三倍做空、三倍做空纳指|ProShares UltraPro Short QQQ
UPRO 标普三倍做多|ProShares UltraPro S&P500
SPXU 标普三倍做空|ProShares UltraPro Short S&P500
SOXL 半导体三倍做多|Direxion Daily Semiconductor Bull 3X
SOXS 半导体三倍做空|Direxion Daily Semiconductor Bear 3X
`;

// 读取人工维护的别名行；每行首个空格分隔代码，避免 ETF 英文名中的空格被拆开。
export function loadUsAliases() {
  const data = new Map();
  for (const line of aliases.trim().split('\n')) {
    const sep = line.indexOf(' ');
    const symbol = line.slice(0, sep);
    const names = line.slice(sep + 1).split(/[、|]/);
    data.set(symbol, [...(data.get(symbol) ?? []), ...names]);
  }
  return data;
}

// 免网络可用的冷门样本和热门 ETF 英文名；只有成功取得全量目录后才确认上市状态。
export const offlineEnglish = {
  MUSA: 'Murphy USA', TGLS: 'Tecnoglass', RLI: 'RLI Corp.', COST: 'Costco Wholesale',
  AVUV: 'Avantis U.S. Small Cap Value ETF', SPY: 'SPDR S&P 500 ETF Trust', SGOV: 'iShares 0-3 Month Treasury Bond ETF',
  JEPQ: 'JPMorgan Nasdaq Equity Premium Income ETF', BRK: 'Berkshire Hathaway'
};
