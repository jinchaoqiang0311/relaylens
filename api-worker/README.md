# RelayLens API / 账号服务

业务代码只有一份 `src/worker.js`，两种运行时共用、逻辑不分叉：

- **当前线上（2026-11-05 起）**：阿里云自托管，入口 `node/server.mjs`（Node 22 + `node:sqlite` 垫片），挂载在 `https://aipaihangbang.cn/relay/api/`。
- **备选**：Cloudflare Workers + D1（`wrangler.toml`），目前未部署。

> 服务器 `/usr/bin/node` 是 v20，没有 `node:sqlite`；账号服务使用独立的 `/opt/node22/bin/node`，不改动系统 Node。
> 根目录 `api-server.js` 是早期的第三份实现，已弃用（读探针库且无建表语句），请勿启动。

## 数据口径

2026-10-22 决策：**所有数据免费开放、Pro 订阅停用**。

- 不再发放 API Key：`POST /register` 返回 `410 deprecated`；`api.html` 的注册弹窗保持停用，构建期也不会给它注入 `apiBase`。
- 用户账号不是「注册」出来的：邮箱验证码 / GitHub OAuth 首次登录即自动建 `users` 记录。
- 依赖 Key 的进阶端点（历史批次 / 原始证据 / Webhook）保留代码但无可用 Key，前端标「规划中·上线后免费开放」，不谎称可用。

## 端点（线上前缀 `/relay/api/`）

| 端点 | 鉴权 | 说明 |
|---|---|---|
| GET `/auth/config` | 无 | 返回 `{email, github}`；未配置的通道为 `false`，前端据此禁用按钮 |
| POST `/auth/email/start`、`/auth/email/verify` | 无 | 邮箱验证码登录，需 `RESEND_API_KEY` |
| GET `/auth/github/start`、`/auth/github/callback` | 无 | GitHub OAuth，回调落在同前缀 `/relay/api/auth/github/callback` |
| GET `/auth/me` | Bearer 会话 | 当前会话 |
| POST `/reviews` | Bearer 会话 | 发表评论（先审后发、一人一站一评） |
| GET `/v1/reviews/{site}` | 无 | 已审核评论；用户主观评分与实测评分严格分离 |
| POST `/claim/apply`、GET `/claim/verify` | Bearer / 无 | 站点认领，域名 `/.well-known/relaylens-claim.txt` 验证 |
| POST `/submit/onboarding`、`/submit/claim` | 无 | 匿名收录 / 认领申请入队 |
| GET `/submit/status?id=` | 无 | 凭 id 查审核进度 |
| GET `/admin/queue`、POST `/admin/{...}/decision` | `X-Admin-Token` | 管理员审核（`admin.cjs` 调用） |
| GET `/v1/meta`、`/v1/ranking`、`/v1/prices`、`/v1/blacklist` | 无 | 免费数据端点，代理 `data/sites.json` 并过滤 |
| POST `/register` | — | 已停用，返回 410 |

限速：免费 60/min/IP；邮件、提交类按各自窗口限流。所有响应带 `version` / `license`(CC BY 4.0)。

## 阿里云部署（当前）

- 代码：`/opt/relaylens/api-worker/{src/worker.js, node/server.mjs, schema.sql}`
- 数据库：`/opt/relaylens/data/api.db`，启动时执行 `schema.sql` 幂等建表
- 服务：`systemctl status|restart relaylens-api`，日志 `journalctl -u relaylens-api -f`
- 环境变量：`/opt/relaylens/api.env`（chmod 600，**不进 git、不进发布目录**）
- nginx：`/www/server/panel/vhost/nginx/extension/aipaihangbang.cn/rl-api.conf`，只接管 `auth/ admin/ claim/ submit/ reviews register v1/` 等更长前缀；`/relay/api/` 兜底仍反代 8899 价格看板，两者互不干扰
- 前端地址：`site.config.json` 的 `apiBase`，构建期注入 `assets/auth.js` 与各页内联占位

### 启用登录通道（当前未配置）

在 `api.env` 填好后 `systemctl restart relaylens-api` 即自动生效，无需改代码、无需重建前端：

```
RESEND_API_KEY=...        # 当前 worker.js 的邮件通道只接 Resend
MAIL_FROM=RelayLens <noreply@aipaihangbang.cn>
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
```

GitHub OAuth App 的回调地址填 `https://aipaihangbang.cn/relay/api/auth/github/callback`。
未配置时 `/auth/config` 返回 `false`、登录弹窗按钮禁用并说明原因，不会假装能发邮件。

## 审核申请 / 评论

`admin.cjs` 从环境变量读地址与 token。建议在服务器上执行，token 不离开服务器、不进聊天：

```
cd /opt/relaylens/api-worker
export RL_API_BASE=https://aipaihangbang.cn/relay/api
export RL_ADMIN_TOKEN=$(grep '^ADMIN_TOKEN=' /opt/relaylens/api.env | cut -d= -f2)
node admin.cjs queue submissions
node admin.cjs decide submissions <id> approve "已核实"
node admin.cjs queue reviews
```

## 本地起服务

```
RL_DB_FILE=/tmp/rl-api.db PORT=8787 SITE_ORIGIN=https://aipaihangbang.cn/relay node api-worker/node/server.mjs
```

本地 Node 需 ≥22（用到了 `node:sqlite`）。未配置邮件/OAuth 时相关端点返回 503 诚实提示。

## Cloudflare Workers + D1（备选，当前未部署）

1. 注册/登录 Cloudflare，安装 wrangler：`npm install -g wrangler && wrangler login`
2. `wrangler d1 create relaylens`，把 `database_id` 填进 `wrangler.toml`
3. `wrangler d1 execute relaylens --remote --file=schema.sql`
4. `node relaylens\probe\scripts\export-api-data.cjs > api-worker\export.sql`，再 `wrangler d1 execute relaylens --remote --file=export.sql`
5. `wrangler deploy`，把输出的 workers.dev 地址回填 `site.config.json` 的 `apiBase`

注意：Cloudflare 部署挂在域名根 `/api/`，而主站 rewrite 规则 `rewrite ^/api/(.*) /index.php?...` 会在 location 匹配前改写根级 `/api/`；上线前须先处理该 rewrite 或改用独立子域。

## 安全要点

- 历史 `keys` 表只存 Key 的 SHA-256（现已停止发放）
- 会话 token 30 天过期；OAuth state 用 `client_secret` 派生摘要做无状态 CSRF 校验
- 评论先审后发、一人一站一评；管理端点强制 `X-Admin-Token`
- 查询全参数化；`api.env` 与任何密钥不进 git、不进发布目录
