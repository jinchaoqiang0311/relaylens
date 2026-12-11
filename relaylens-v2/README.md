# RelayLens v2 · 静态前端

深墨底的「审计台」风格前端，纯静态、零依赖。数据来自 `../relaylens-home/data/sites.json` 与 `details/*.json`，由脚本裁剪成 `assets/data.js`。

## 页面

| 页面 | 内容 |
| --- | --- |
| `index.html` | 首屏 + 证据卡 + 累计指标 + 五场景榜单（可展开评分构成/证据链）+ 同模型价差梯 |
| `compare.html` | 比价台：19 个模型 × 各站分组，公示价 / 组倍率 / 到手价 / 对账并排，可展开全部渠道 |
| `site.html?site=aixoras` | 单站档案：评分构成、逐笔对账、证据链、性能、商务条款、证书、逐笔流水 |
| `method.html` | 方法论文档：三因子、对账、权重表、空值语义、批次回溯、边界与许可 |

## 运行

```bash
# 本地预览（零依赖静态服务器）
node relaylens-v2/serve.mjs
# → http://localhost:4173
```

也可以直接双击 `index.html`（所有数据已内联为 `assets/data.js`，file:// 下可用）。

## 数据更新

数据源变化后重新生成：

```bash
node relaylens-v2/build-data.mjs
```

脚本只做字段裁剪，不改动任何数值；口径与空值语义原样保留。

## 设计约定

- 深墨底 `#0a0c0b` + 骨白字 `#eef0e9`，荧光黄绿 `#d9f56f` 只做少量强调；铜色 `#e2b264` 用于价格/证据。
- 顶栏右侧提供背景色切换：深墨「夜读」⇄ 暖纸「纸本」。选择写入 `localStorage.rl-theme`，首屏由内联脚本在样式加载前应用，避免闪白；浅色主题只替换 `html[data-theme="light"]` 下的色值 token，布局与数据不变。
- 标题用本地宋体栈（Songti SC / SimSun），数据一律等宽字体 + `tabular-nums`。
- 极细线、直角、大留白；表格行可展开，展开区给出评分构成与证据，而不是装饰。
- 三种空值（不适用/未测/未声明）用不同颜色与文案区分，空值沉底、不参与评分。
- 动效克制：入场位移 + 数字滚动，`prefers-reduced-motion` 下全部关闭。

## 目录

```
relaylens-v2/
├── index.html / compare.html / site.html / method.html
├── assets/
│   ├── theme.css     设计 token 与全部样式
│   ├── app.js        原生渲染层（榜单/比价/站点/方法）
│   ├── data.js       生成产物，勿手改
│   └── favicon.svg
├── build-data.mjs    数据裁剪脚本
└── serve.mjs         本地预览服务器
```

## 与旧站的关系

本目录是独立的新前端，不改动 `relaylens-home/` 与构建链。确认设计方向后，再把页面迁入 `relaylens-home/` 或改造 `build-relay.js` 接入发布流程。
