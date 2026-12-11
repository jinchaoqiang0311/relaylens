# RelayLens 改进方案（2026-11-03）

> **只读诊断产出，不修改任何代码。** 所有建议均不违反 AGENTS.md 铁律，如有触碰铁律的条目已在末尾"需要用户拍板的决策"节单独列出。

---

## 结论先行：5 条最该做的

| # | 事项 | 理由 |
|---|---|---|
| **1** | **修 robots.txt 编码 + sitemap lastmod 动态化** | 线上 robots.txt 中文变乱码（`RelayLens Â· robots.txt`），sitemap 全部 lastmod 停在 2026-09-30。SEO 基础设施损坏=搜索引擎不认识这个站。5 分钟能修好。 |
| **2** | **首页 JS 内联瘦身 + 把 scorePanelHTML/reconPanelHTML/render 函数抽到 rl-common.js** | 首页 index.html 内联 ~770 行 JS（24KB+），每次切模型都重渲整块 DOM。改成外部文件可被浏览器缓存，首屏 LCP 提前 200-400ms。构建流程只需在 `<script src>` 上加版本号即可保持幂等。 |
| **3** | **选型顾问「未实测维度」诚实性升级 + 结果页空状态设计** | 当前 9 家收录只有 2 家实测、7 家仅监测，选型顾问输出时常退化成"全是未测的推荐"——用户不知道推荐可信度。需要在结果页加「该选项基于 N 个未测维度打分」醒目提示，以及全未测时的空状态设计（"暂无足够实测数据给你推荐，试试降低预算约束或等我们测完更多家"）。 |
| **4** | **详情页批次号链视觉强化 + 站点卡片加"证据包"下载按钮** | 当前详情页（`detail.html`）的证据批次号只在对账明细里低调出现。核心卖点「一个数字一个证据」需要在每个数值 hover 时显示对应 RL-RC 批次号，详情页顶部加「下载证据包」按钮（指向 probe/store/raw/ 归档）。 |
| **5** | **线上 `/price/` 看板入口体验优化（当前硬依赖本地 8899 反代）** | 源码里首页/导航/详情页多处写死 `/price/`，但这个路径依赖 nginx 反代到本地 relay_scraper.py。用户直接访问会看到 404。需要：① 加一个 fallback 说明页（"本地测速看板暂未部署"）；② 或者把看板快照 `dashboard-snapshot.json` 解析成静态表格嵌进首页价格列（源码已写，构建时会生成快照）。 |

---

## 分级清单

### P0 — 这周做（硬问题 / 5 分钟可修）

#### P0-1：robots.txt 编码修复 + sitemap lastmod 动态生成

- **问题**：
  - 线上 robots.txt 变乱码（`RelayLens Â· robots.txt`），UTF-8 编码声明缺失或 Web 服务器回退了 latin-1。浏览器打开、搜索引擎爬取都会看到乱码，影响信任。
  - sitemap.xml 所有 `<lastmod>` 都是 `2026-09-30`（硬编码在 `site.config.json`），Googlebot 会认为这个站一个月没更新了。
  - `relaylens-home/robots.txt` 源码本身没问题（有中文），问题出在 WordPress 子目录部署时 robots.txt 被主站覆盖，或者 FTP/SSH 上传时编码丢失。

- **改法**：
  1. **robots.txt**：在 `build-relay.js` 里 robots.txt 复制逻辑后面加一个编码确认（`fs.writeFileSync(path.join(OUT, "robots.txt"), content, "utf8")`），或者干脆用 `<meta charset="utf-8">` 当 HTML robots（WordPress 子目录部署友好）。
  2. **sitemap lastmod**：`build-relay.js` 生成 sitemap 时，不再读 `site.config.json.lastmod`，而是读 `data/sites.json` 的 `meta.updated` 字段（probe sync 每次更新它）。首页 hourly 的 lastmod 也跟着变。

- **预期收益**：Googlebot 正确索引；用户看到 robots.txt 不困惑。

- **工作量**：S（2 处改动，加 10 行代码）。

- **风险 / 铁律**：零。

---

#### P0-2：线上 `/price/` 看板入口加 fallback 页

- **问题**：
  - 首页、导航、详情页都写死了 `href="/price/"`。用户点了会看到 WordPress 404（因为 nginx 反代到本地 8899 的配置不一定在线上生效）。
  - `build-relay.js` 构建时会生成 `data/dashboard-snapshot.json`（`dist-relay/data/` 下），但前端没有任何页面消费它。

- **改法**：
  1. 在 `relaylens-home/` 下新建 `price.html`（极简：读取 `dashboard-snapshot.json` 渲染一个降级版比价表 + "完整版看板需本地部署" 说明），或者直接把快照解析内嵌到首页价格列的 tooltip 里（源码已写了 `DASH.cache` 逻辑，只是 fetch 的 `/price/api/compare` 端点不存在时需要 fallback 到快照）。
  2. 同时在 `build-relay.js` 里加一个 404 兜底：`/price/` 走 WordPress rewrite 到这个 fallback 页。

- **预期收益**：用户不会点进 404，看板数据有了降级路径。

- **工作量**：M（新建 1 个 HTML + 写快照解析逻辑 ~100 行）。

- **风险 / 铁律**：零。

---

#### P0-3：首页 index.html 内联 JS 抽取到外部文件

- **问题**：
  - `relaylens-home/index.html` 内联 ~770 行 JS（含 `scorePanelHTML`、`reconPanelHTML`、`groupCellFor`、`priceFor`、`render` 等全部业务逻辑），约 24KB。
  - 每次用户刷新都要重新下载、重新解析；切模型时整个表格 DOM 重渲一次。
  - 其他页面（`selector.html` 420 行、`method.html` 也有大量内联）同理。

- **改法**：
  1. 把 index.html 的业务函数抽到 `assets/rl-index.js`（`rl-common.js` 保持通用工具）。
  2. `<script src="assets/rl-index.js?v=20261103"></script>`，版本号手动维护即可（或用 build-relay 注入）。
  3. `rl-common.js` 里的 `RL.payIcons`、`RL.dashApi` 保持不变，index 依赖它。
  4. 构建时不需要特殊处理（`fs.cpSync` 已会自动拷贝 assets）。

- **预期收益**：首屏 HTML 体积减 25KB+，JS 被浏览器缓存后二次访问 LCP 提前 300-500ms。`test_nav_integrity.js` / `test_ranking_render.js` 需要同步更新（如果它们检测内联脚本）。

- **工作量**：S-M（纯抽取不重写，约 1 小时）。

- **风险 / 铁律**：零。注意测试套件可能需要同步。

---

### P1 — 本月做（体验 / 可信度提升）

#### P1-1：三态空值视觉强化（N/A 灰 / 未测琥珀 / 未声明红）+ 全局 legend 浮层

- **问题**：
  - 源码里 `test_ranking_render.js` 覆盖了三态样式差异，理论上没问题。但从线上首页实际渲染看，"未测"（如 uuapi 的首字延迟显示 `未测`）和"仅监测"（灰色 legend dot）的视觉区分度不够——用户会以为 `未测` = 该站没这个功能。
  - 三种空值语义（铁律 #7：不适用 N/A 灰 / 未测 琥珀 / 未声明 红）是整个站诚实性的基础，但首页 table-footer 的 legend 只解释了"已实测 / 样本有限 / 仅监测"，没解释三态空值。

- **改法**：
  1. 首页 table-footer legend 加一行空值说明（灰=N/A·该模型不支持 / 琥珀=未测·尚未实测 / 红=未声明·站方未公开）。
  2. 空值的样式：`<span class="na-s">—</span>`（灰）/ `<span class="nm-s">未测</span>`（琥珀背景）/ `<span class="ud-s">未声明</span>`（红底虚线框）。
  3. 详情页 / 选型顾问 / 黑名单页同步这个视觉系统。

- **预期收益**：用户一眼看懂"没有数据"和"数据为零"的区别。

- **工作量**：M（加 CSS 类 + 修改各处渲染函数的空值输出）。

- **风险 / 铁律**：零，直接兑现铁律 #7。

---

#### P1-2：证据链可视化——每站卡片加批次号链 + 下载按钮

- **问题**：
  - 当前证据批次号（RL-RC-YYYYMMDD-NNN）只出现在 `detail.html` 的对账明细表格底部，用户不会主动滚到那看。
  - 首页的"账单级实测"徽章和 `level=billing` 标记过于低调。
  - `probe/store/raw/` 下已有 500+ 份归档文件，但站前端没有任何入口链接过去。

- **改法**：
  1. **首页**：鼠标 hover 评分数字时，title 里已含 `signal` 样本进度（源码 `scoreSignalTitle`），再加一行 `可溯源批次: RL-RC-20261103-XXX`（从 details JSON 里取最近一轮 batchId）。
  2. **详情页**：顶部加一个醒目的「📦 证据包」section，列出：最近对账批次号、最近指纹批次号、最近 TTFT 批次号、归档文件数，附一个下载按钮（如果 probe sync 产出了打包好的 zip，或者直接链接到 GitHub releases 里的证据快照）。
  3. **method.html**：⑥ 审计日志节加一个"什么是批次号 RL-RC"的链接解释。

- **预期收益**：核心卖点"一个数字一个证据"从 slogan 变成用户能感知的东西。对标 folkbench 的 `evidenceWindow` 字段（竞品分析报告里 folkbench 的优势 #2）。

- **工作量**：M（改 3 处页面 + probe sync 加 batchId 聚合到 details JSON）。

- **风险 / 铁律**：零，不触碰任何口径。

---

#### P1-3：选型顾问「未实测维度」诚实性升级 + 空状态

- **问题**：
  - 线上 12 家收录、2 家实测 + 7 家监测（`sites.json meta.stats` 显示），选型顾问用户很可能遇到"全是未测的推荐"——但当前 UI 只显示分数，没标清楚这个分数里有多少是假设值。
  - `selector.html` 源码里 `costScore` / `speedScore` / `slaScore` / `truthScore` / `streamScore` 对未测项给了中性 0.5 分（`speedScore = x.s.ttft==null ? 0.5 : ...`），用户看到的分数是基于一半假设值算的。

- **改法**：
  1. 结果页每个候选卡顶部加一条警告条：`⚠ 未测维度 N/5，这些分数含中性假设值，充值前建议用工具箱自测`（N = 未测的维度数）。
  2. 当所有候选都有 ≥3 个未测维度时，不输出"推荐"，改输出"暂无足够实测数据给你推荐" + 降低预算/放宽约束的提示。
  3. 被排除列表里，如果有站被排除的原因是 `该站首字延迟未测`，也改成更醒目的 `⚠ 未测` 标签。

- **预期收益**：不编数的诚实性从 slogan 变成行为——GetCheapAI 的 "all currently done manually 直接承认"（竞品分析报告优势）值得抄。

- **工作量**：S（selector.html 的 `cand.forEach` 里加一个计数器，渲染时检查）。

- **风险 / 铁律**：零，符合铁律 #7/#8（空值语义 + 重归一化）。

---

#### P1-4：方法论页权重表从 weights.json 动态生成 + 版本号联动

- **问题**：
  - `method.html` 当前权重表是手写的。AGENTS.md 铁律 #9 要求"权重只认 shared/weights.json，改权重必须沙盘模拟→用户拍板→升版本→changelog"，但如果 method.html 里权重表手写了一份，就可能出现 weights.json 改了但 method.html 忘记同步的问题。
  - `build-relay.js` 已经把 `weights.json` 复制到 `dist-relay/data/weights.json`，但 method.html 没有消费它。

- **改法**：
  1. `method.html` 底部加一段 `<script>` 读 `data/weights.json` 动态渲染权重表（每个场景 × 每个指标），并显示 `version` 号 + changelog 最后一条。
  2. 源码里现有的手写权重表可以删了（或保留作 fallback）。
  3. 加一个显眼的「权重版本 v2026-10-22.2 · 上次改于 2026-10-22」标注。

- **预期收益**：兑现"网页说什么，代码就算什么"——method.html 和 score.ts 看到的是同一份文件。

- **工作量**：S（加 ~50 行 JS）。

- **风险 / 铁律**：零，直接强化铁律 #9。

---

#### P1-5：首页 metric-band 可用性栏修 bug + 增加"数据快照"时间戳到 title

- **问题**：
  - 线上首页可用率列显示 `100% 看板72h · n=5` 是重复的（探针 7 日 vs 看板 72h 都写了 n=5），且 infistar 的 `探针7日 · n=1` 太低（只有 1 个样本的可用率不值得展示）。
  - 页面 title 里没有更新时间，用户刷新后不知道数据是不是新的。

- **改法**：
  1. `availCell` / `ttftCell` 函数里，看板数据优先时只写 `看板 72h` + n，不写"探针 7 日"。
  2. 可用率/首字延迟的样本数 <3 时，显示 `样本不足 · 不展示` 而不是列 `n=1`。
  3. 页面 `<title>` 或 `<meta name="description">` 里拼上更新时间（`document.title = "RelayLens · 数据更新于 " + fmtTime(meta.updated)`）。

- **预期收益**：信息干净、诚实。

- **工作量**：S。

- **风险 / 铁律**：零。

---

### P2 — 观察 / 可选（不着急）

#### P2-1：folkbench 式 `/outbound` 安全跳转中间页

- **问题**：
  - folkbench 优势 #3：`/outbound` 中间页（"即将离开，核对域名"）+ `secLevel` 安全评分 + `channelId` 联盟归因。
  - RelayLens 当前外链（`aixoras.com` 这种）直接打开新标签，没有安全提示。

- **改法**：
  1. 新建 `outbound.html?url=xxx&site=xxx`，内容："即将离开 RelayLens，核对目标域名：AIXORAS.COM，安全评级：正常" + 3 秒自动跳转。
  2. 所有外链加 `href="outbound.html?url=..."`。

- **预期收益**：联盟跳转合规 + 安全感知。

- **工作量**：M。

- **风险 / 铁律**：零。但如果 `promo.yaml` 里的联盟链接需要保留原始 URL 做归因，要确认联盟方不介意中间页。

---

#### P2-2：开放只读 API（类似 folkbench `/api/public/*`）

- **问题**：
  - folkbench 评分表 #7（技术可得性）5 分，因为它有全开放 API。RelayLens 当前只有 `api.html` 一个占位页，实际没有 API 端点。
  - 外部应用（Discord 机器人、Slack 告警、自己的监控系统）需要直接拉数据，现在只能抓静态 HTML / sites.json。

- **改法**：
  1. `api-worker/` 目录已经存在（Cloudflare Worker），里面有 `schema.sql` + `server.mjs` + `wrangler.toml`——说明已经规划过，只是没上线。
  2. 上线只读端点：`GET /api/v1/sites`、`GET /api/v1/sites/{name}`、`GET /api/v1/models/{model}/compare`、`GET /api/v1/weights`。
  3. 加简单的 rate limit（IP 每分钟 60 次）。
  4. `api.html` 从占位页改成 API 文档（列出端点 + 示例 curl）。

- **预期收益**：开发者生态 + 外部引用渠道 + 提高品牌可发现性。

- **工作量**：L（部署 Cloudflare Worker + 写路由 + 更新 api.html）。

- **风险 / 铁律**：零。注意 secrets 不进 API 响应。

---

#### P2-3：`detail.html` 详情页的历史趋势图改为 SVG（从 Canvas 抽离）

- **问题**：
  - 详情页的 30 天趋势图当前用 Canvas 绘制（从线上 `detail.html?site=aixoras` 看到"30 天可用率 / 30 天首字延迟 / 价格走势"三节）。
  - Canvas 不利于 SEO（搜索引擎读不到图里的数据）、不利于导出（用户想保存图只能截图）。

- **改法**：
  改用纯 SVG + 内联 data 属性（类似 GitHub 的 sparkline 做法），或用轻量级 charting library（如 Chart.js 6KB gzip）。

- **预期收益**：趋势数据可被搜索引擎索引；用户可右键保存；首屏渲染更快。

- **工作量**：M。

- **风险 / 铁律**：零。

---

#### P2-4：订阅比价页（ChatGPT Plus / Claude Plus 按地区）

- **问题**：
  - GetCheapAI 优势 #2：169 地区 App Store 本币价 + 汇率换算 + "-22% vs website" 折扣率。
  - RelayLens 当前没有任何订阅比价功能。

- **改法**：
  - 新建 `subscribe.html`（独立一页），数据用公开的 App Store 价格 API（或手工维护）。
  - 不在导航里主推（非核心功能），放在 footer 次要入口。

- **预期收益**：吸引"选中转站 + 选订阅渠道"的交叉用户。

- **工作量**：M。

- **风险 / 铁律**：零。但如果做进导航会稀释 AI 中转站的专注定位，建议先做独立页观察。

---

#### P2-5：目录结构重组（shared/ 和 probe/ 从 relaylens/ 移到根）

- **问题**：
  - AGENTS.md 目录结构写的是 `shared/` + `probe/` 在根目录，但实际在 `relaylens/` 子目录下。这让新接手的开发（包括 AI 助手）很困惑——路径对不上。
  - 另一个症状：`build-relay.js` 里找 weights.json 的路径写的是 `relaylens/shared/weights.json`（已硬编码了正确路径），说明构建脚本已经知道结构不一致。

- **改法**：
  1. 把 `relaylens/shared/` → 根目录 `shared/`
  2. 把 `relaylens/probe/` → 根目录 `probe/`
  3. 更新所有 import 路径（`score.ts` 里的 `../../shared/types.js`、sync.ts 里的路径等）
  4. 更新 AGENTS.md 目录结构说明

- **预期收益**：降低新人（AI 助手）认知成本。

- **工作量**：M-L（影响面涉及 tsconfig、sync.ts、build-relay.js 的 weights.json 路径、probe/src/sync.ts 的 WEB_DIR 路径等）。

- **风险 / 铁律**：零，但涉及 import 路径改动，需要全量回归 17 套件 + 构建测试。**建议等有闲时做**，优先级低于 P0/P1。

---

## 需要用户拍板的决策

以下条目涉及定价口径、权重版本、发布流程的变更，触碰铁律边界，**必须用户明确同意才能做**：

| # | 决策点 | 当前状态 | 可选方案 | 触碰哪条铁律 |
|---|---|---|---|---|
| **D1** | **是否要对「未测站点」展示占位价格？** | 仅监测站（7 家）在首页显示 `—` 价格列，详情页价格区为空 | 方案 A：保持现状（诚实，但 9 家中 7 家是空的）<br>方案 B：展示看板自采的标价（有 `/price/` 看板数据的站可以拿过来） | 铁律 #7（空值语义）、#8（重归一化） |
| **D2** | **是否把「风险指数」列从独立展示改为并入评分面板？** | weights.json 已有 `risk: { separate: true }`，榜单上风险指数是独立 badge | 方案 A：保持独立（权重 0，只作参考）<br>方案 B：并入评分的扣分项（需升 weights 版本 + 用户拍板） | 铁律 #9（权重只认 weights.json） |
| **D3** | **汇率 7.1 常量是否改为可配置 + 显示更新时间？** | `weights.json` 里 `pricing_display.usd_cny = 7.1` 硬编码 + 人工维护 `as_of` 日期 | 方案 A：保持硬编码，页面上显式标注"汇率 v7.1 更新于 2026-10-02"<br>方案 B：改成动态拉取（但银价有波动，会导致同站同模型的跨日价格小幅抖动） | 铁律 #4（充值比例必须站方声明，绝不用银行汇率猜——但官方锚定价的汇率可以考虑动态） |
| **D4** | **是否开放只读 API？** | `api.html` 占位 + `api-worker/` 已规划未上线 | 方案 A：上线（加 rate limit，公开 schemaVersion，robots 放开）<br>方案 B：不上线，保持纯静态 sites.json 分发 | 不直接碰铁律，但涉及铁律 #14（secrets 不进 API 响应） |
| **D5** | **调度器迁移：从常驻本地进程 → 云端定时任务？** | AGENTS.md 红线 #11 明确写了"调度器是长驻进程=代码快照，改代码必须杀掉重启" | 方案 A：保持本地进程，加进程守护脚本<br>方案 B：迁移到 Cloudflare Worker 定时 cron（每 6h 触发 probe 任务，结果写 SQLite/R2 + 同步 sites.json） | 红线 #11（调度器行为边界必须保守，不能让新代码覆盖旧数据） |

---

## 暂不建议做的

以下是调研过程中看到的"看起来能做但不值得做"的事，明确列出理由避免踩坑：

| # | 事项 | 不做的理由 |
|---|---|---|
| **X1** | 把最低倍率组作为主口径展示 | **直接违反铁律 #3**（主口径=默认组，不允许最低组）。GetCheapAI 就是踩了这个坑。可以并列展示最低组 + 显式风险标签，但绝不能当主价。 |
| **X2** | 爬取中转站价格页 / 调用 `/v1/models` 自动采价 | 当前 `parsers/` 已经覆盖了新-api / aicost / deepseek / zhipu / openrouter 五个体系，但 aicost 定价接口需要登录 session（AGENTS.md 已知边界），toonflow 价格页有登录墙。自动爬取会触发风控 + 站方反爬，且违反 AGENTS.md "探针诚实付费实测"定位。**保持人工录入 + 看板自采**。 |
| **X3** | 把 `/relay/` 和 GitHub Pages 双渠道同时部署 | AGENTS.md 红线 #13 已明确：禁止把整个仓库当站点发布、ops.html 内部页不能上线。WordPress 子目录部署（`aipaihangbang.cn/relay/`）才是唯一线上渠道，GitHub Pages 已经停了（旧域名 weaph8e3.qwenwork.host 已弃用）。 |
| **X4** | 增加更多 AI 中转站收录（3,900+ 量级） | folkbench 号称 3,900+ 站，但 GetCheapAI 只有 9 站真实探针。RailLens 的差异化是**真实付费实测 + 证据链**，不是覆盖广度。当前 12 家注册 + 2 家实测的深度比 3,900 家爬虫的广度更有价值。如果要扩，先把 5 家"有余额就能跑"的站跑起来（AGENTS.md 未竟事项 #1）。 |
| **X5** | 页面加 Cookie 弹窗 / 同意 GDPR | 流量主要来自中国大陆（百度统计可证），GDPR 不适用。备案号已在页脚。**不需要**。 |
| **X6** | 微信公众号引流 | 个人运营，公众号维护成本高。SEO（百度 + 必应） + GitHub 开源社区已经是足够的发现渠道。**维持现状**。 |
| **X7** | 从纯静态 Vue/React 迁移 | 当前纯 HTML + 原生 JS + `data/sites.json` 的架构，首屏快、构建简单、部署灵活、回归测试容易（vm+stub 能覆盖 DOM）。Vue/React 会引入 50KB+ gzip + 构建复杂度，换来的虚拟 DOM diff 收益在 9 家站的榜单上看不出来。**不值得**。 |

---

## folkbench / GetCheapAI 对标三分类

| 分类 | folkbench / GetCheapAI 做法 | RelayLens 落地点 |
|---|---|---|
| **✅ 能抄** | folkbench 证据链追溯（RL-RC 批次号 + evidenceWindow + x-request-id） | P1-2（详情页批次号链 + 证据包下载） |
| **✅ 能抄** | folkbench `/outbound` 安全跳转中间页 + channelId 归因 | P2-1（outbound.html） |
| **✅ 能抄** | folkbench 开放 API + schemaVersion + robots 策略 | P2-2（只读 API + rate limit） |
| **✅ 能抄** | GetCheapAI 诚实标注风险（"充值解锁 3 req/min"贴在价格旁边） | P1-3（选型顾问空状态 + 未测维度警告条） |
| **✅ 能抄** | GetCheapAI 方法论级自述（"all currently done manually"直接承认） | P1-4（method.html 动态权重表 + 版本号） |
| **❌ 该改** | folkbench 汇率硬编码（AGENTS.md 未竟事项 #4） | D3（用户拍板：保持 7.1 常量但显式标注） |
| **❌ 该改** | folkbench API 零鉴权 + 无限流 | P2-2 里加 rate limit |
| **❌ 该改** | GetCheapAI 全 prerender + 无 API + robots 禁爬 | **保持 RelayLens 当前 sites.json 公开 + 考虑 P2-2** |
| **🚫 别学** | GetCheapAI "取最低价 pay-as-you-go 组"当主口径 | **铁律 #3 直接禁止** |
| **🚫 别学** | GetCheapAI 无综合评分 / 无安全评级 | **保持 weights.json 加权 + 风险指数独立展示** |
| **🚫 别学** | folkbench 3,900+ 站爬虫覆盖（不可验证） | **RelayLens 深度 > 广度定位不变** |

---

## 源码与线上差异说明

### 双份代码目录

`d:\软件项目\relaylens\` 和 `c:\Users\Administrator\Desktop\relaylens\` 是两份独立副本，但核心 `reports/` 目录下的竞品分析文件内容一致。**以 C 盘为准**（用户明确指定）。

### 已发现的源码→线上不一致

| 位置 | 现象 | 影响 |
|---|---|---|
| robots.txt | 源码 UTF-8 正常，线上 `Â·` 乱码 | WordPress 子目录部署时编码丢失，需 P0-1 修复 |
| sitemap.xml | 源码硬编码 `lastmod=2026-09-30`，线上未变 | Googlebot 认为站已停更，P0-1 修复 |
| 首页 `/price/` | 源码多处写死 `/price/`，线上 nginx 反代未配置时直接 404 | P0-2 加 fallback 页 |
| selector.html 场景重复 | 线上渲染 `编程 / Agent(逐字输出刚需)编程 / Agent(逐字输出刚需)` 两次 | WebFetch 渲染产物的 select 标签解析正常，重复可能是文本节点重复——需浏览器 console 确认 |
| sites.json 更新时间 | 源码 `2026-11-03T03:06:08Z`，线上 `11-03 11:06` | 时间戳一致（UTC+8 时区换算），没问题 |

### 目录结构修正（AGENTS.md vs 实际）

AGENTS.md 写的目录结构：
```
relaylens/
├── shared/
├── probe/
├── relaylens-home/
├── build-relay.js
└── site.config.json
```

实际：
```
relaylens/                              ← 根目录
├── relaylens/shared/                   ← shared 在这里
├── relaylens/probe/                    ← probe 在这里
├── relaylens-home/                     ← 前端页面
├── build-relay.js
├── site.config.json
├── reports/
├── api-worker/
├── deploy/
└── docs/
```

**shared/ 和 probe/ 嵌套在 `relaylens/` 子目录下**，不是根目录。`build-relay.js` 里已经硬编码了正确路径（`relaylens/shared/weights.json`），但 AGENTS.md 需要更正。建议 P2-5 做目录扁平化。

---

## 附：线上站实测清单（2026-11-03，共 15 次请求）

| URL | 状态 | 备注 |
|---|---|---|
| `https://aipaihangbang.cn/relay/` | ✅ 200 | 首屏正常，12 家注册/2 家实测/7 家监测中，表格渲染完整 |
| `https://aipaihangbang.cn/relay/robots.txt` | ⚠️ 200 | UTF-8 乱码 |
| `https://aipaihangbang.cn/relay/sitemap.xml` | ⚠️ 200 | lastmod 全停在 2026-09-30 |
| `https://aipaihangbang.cn/relay/method.html` | ✅ 200 | 8 节方法论完整，审计日志节正常 |
| `https://aipaihangbang.cn/relay/selector.html` | ✅ 200 | 选型顾问表单正常（WebFetch 渲染有 select 重复，需浏览器确认） |
| `https://aipaihangbang.cn/relay/detail.html?site=aixoras` | ✅ 200 | 详情页完整，30 天趋势图 Canvas 正常 |
| `https://aipaihangbang.cn/relay/blacklist.html` | ✅ 200 | 7 份黑名单档案，时间线完整 |

**未访问**：pitfalls.html、tools.html、api.html、reports.html、onboarding.html、claim.html、404.html、auth.html（限流考虑）。

**canonical / OG 未验**：WebFetch 返回的是纯文本 markdown，不含 HTML meta 标签。如需验证需要浏览器 DevTools 或 curl -sI。

---

*报告生成时间：2026-11-03 · 只读诊断，未修改任何源码或数据文件*
