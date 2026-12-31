# Stock market

Stock market 是 Orca 的证券自选面板。可搜索美股、ETF、ADR、港股和 A 股，调整自选顺序，查看历史日线及可用的行情快照。需要 Orca 1.4.274 或更高版本。

## 安装与使用

- 在 Orca 插件市场搜索 **Stock market**，发布者应为 **liuxin-2016**。也可从 GitHub 的版本标签安装，例如 `orca plugin install liuxin-2016/orca-market-desk@v0.6.6`。首次安装时核对 Orca 显示的发布者、版本和权限。
- 在侧栏打开 **Stock market**。可输入 `msft.us`、`NASDAQ:NVDA`、`BRK-B`、`00700.HK`、`600519.SH` 或名称。精确代码优先。中文名称按简繁归一，另有人工维护的常见简称，英文覆盖因供应商而异。完整的代码通常比简称准确。
- 自选可用拖动或键盘排序。聚焦行首手柄后，按空格或回车拿起，使用方向键、Home 或 End 移动，再按空格或回车保存。顺序及选中项随此安装保存。
- 市场安装标识是 `liuxin-2016.market-desk`。开发加载使用 `local.market-desk`。两者的存储与密钥空间独立，第一次从市场安装时需要重新添加想要的自选，并自行配置想使用的授权。

## 界面预览

截图使用隔离示例自选和合成日线。实际行情快照取决于数据供应商、证券覆盖、交易时段和你的授权。

- [跨市场搜索](assets/screenshot-search.png) 展示港股和美国交易所的 ETF 查询结果，以及加入自选的入口。
- [自选与日线详情](assets/screenshot-watchlist.png) 展示跨市场自选及涨跌幅、当日统计字段和自备授权入口。

## 免密数据

| 功能 | 运行时访问的服务 | 覆盖 |
| --- | --- | --- |
| 美股目录 | [TickFlow 免密美股标的](https://github.com/tickflow-org/tickflow/blob/main/tickflow/client.py)与 [Nasdaq Listed](https://www.nasdaqtrader.com/trader.aspx?id=symbollookup) | TickFlow 提供美股证券与名称，Nasdaq Listed 补充该交易所的英文全称及 ETF 等分类。其余证券的交易所和 ETF、ADR 分类可能缺失或仅为已知映射。 |
| 美股日线、补充英文搜索 | [Market History](https://getmarkethistory.com/docs/quickstart) | 美股免密接口最多返回最近 100 根日线；英文补查依赖供应商覆盖及连通性。 |
| 港股目录与日线 | [TickFlow 免费 API](https://github.com/tickflow-org/tickflow/blob/main/tickflow/client.py) | 港元股票、ETF、基金；日线最多 100 根。英文名称和非港元柜台覆盖有限。 |
| 沪深搜索与日线 | [BaoStock 匿名 API](https://baostock.com/mainContent?file=pythonAPI.md) | 沪深 A 股，停牌填充行不作为实盘日线。北交所免密名称覆盖限人工条目和自选。 |

港美目录每日在 Orca 活跃时更新。请求失败后沿用最后成功版并逐步退避。首次离线时只能使用内置名称和已保存的自选。目录和日线可能滞后，持有报价或历史缓存也不代表当前仍挂牌。实时快照和日线分别标明来源。

## 自备授权

面板的 **行情授权** 允许保存、替换或移除个人密钥。行情服务的用量、许可和可访问证券由供应商及你的账户决定。

| 供应商 | 用途 | 发送地址 |
| --- | --- | --- |
| [TickFlow](https://docs.tickflow.org/zh-Hans) | 行情快照 | `https://api.tickflow.org/v1/quotes` |
| [Alpha Vantage](https://www.alphavantage.co/terms_of_service/) | 补充搜索和日线 | `https://www.alphavantage.co/query` |
| [Tushare](https://tushare.pro/document/1?doc_id=405) | 补充沪深或港股目录及港股日线 | `https://api.tushare.pro` |

免密接口分别访问 `free-api.tickflow.org`、`www.nasdaqtrader.com` 和 `getmarkethistory.com`，BaoStock 使用其匿名 TCP 服务 `public-api.baostock.com:10030`。插件按请求将查询词或代码发送给对应供应商。口令只送给对应授权服务，使用固定 HTTPS 地址并拒绝重定向。插件不含遥测、发行方账户或共享密钥。供应商数据按各自条款使用，包括 [Market History 数据许可](https://getmarkethistory.com/docs/terms) 和 [BaoStock 免责声明](https://www.baostock.com/disclaimer)。发行包不包含供应商快照、历史行情或用户数据。

## Orca 权限与许可证

- `trusted-worker` 在 Orca 主机上运行 Node.js 工作进程，处理网络访问和本地缓存。
- `storage:own` 保存自选、目录、额度和可用行情的私有缓存。
- `secrets:own` 将自备授权存入 Orca 为该插件提供的加密密钥存储。

项目的原创源码采用 [MIT 许可证](LICENSE)。[Unicode 字形映射](src/han-variants.mjs)按该文件内的 Unicode License V3 和原始版权声明使用。数据供应商的响应仍适用各自条款。

在项目目录运行 `node --test`、`orca plugin validate .`、`orca plugin test .` 和 `orca plugin check .` 验证。
