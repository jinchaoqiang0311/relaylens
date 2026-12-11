/* API contract test: promises on api.html must match api-worker implementation. */
const fs = require("fs");
let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; } else { fail++; console.log("FAIL " + m); } }

const api = fs.readFileSync(__dirname + "/relaylens-home/api.html", "utf8");
const worker = fs.readFileSync(__dirname + "/api-worker/src/worker.js", "utf8");
const schema = fs.readFileSync(__dirname + "/api-worker/schema.sql", "utf8");
const readme = fs.readFileSync(__dirname + "/api-worker/README.md", "utf8");

const promised = ["v1/ranking", "v1/prices", "v1/blacklist", "v1/meta", "v1/batches", "v1/receipts/", "v1/webhooks"];
for (const ep of promised) ok(worker.includes(ep), "worker implements: " + ep);
/* 2026-10-22 决策:数据全开放、Pro 订阅停用 → API Key 发放整体停用,
   账号体系改由 auth/* 登录即建号。契约断言跟着口径走,不要求旧的发 Key 行为。 */
ok(worker.includes("/register") && worker.includes("deprecated"), "API Key 注册已停用(数据全开放)");

/* 账号/评论/认领/收录(2026-10-11 决策:邮箱验证码+GitHub OAuth;先审后发;自由五星) */
for (const ep of ["auth/email/start", "auth/email/verify", "auth/github/start", "auth/github/callback", "auth/me",
  "/reviews", "v1/reviews/", "claim/apply", "claim/verify", "submit/onboarding", "submit/claim", "submit/status", "admin/queue", "decision"]) {
  ok(worker.includes(ep), "worker implements: " + ep);
}
ok(worker.includes("RESEND_API_KEY"), "邮件验证码依赖 Resend(未配置=503 如实提示,不假装发送)");
ok(worker.includes("status='pending'") && worker.includes("先审后发"), "评论先审后发");
ok(worker.includes("stars < 1 || stars > 5") || worker.includes("stars_1_to_5"), "自由五星 1-5 校验");
ok(worker.includes("UNIQUE(site,user_id)") || schema.includes("UNIQUE(site, user_id)"), "一人一站一评");
ok(worker.includes("token_mismatch") && worker.includes("relaylens-claim.txt"), "认领走域名 token 文件验证");
ok(worker.includes("X-Admin-Token") && worker.includes("ADMIN_TOKEN"), "管理端点强制 admin token");
ok(schema.includes("CREATE TABLE IF NOT EXISTS users"), "D1 表: users");
ok(schema.includes("CREATE TABLE IF NOT EXISTS sessions"), "D1 表: sessions");
ok(schema.includes("CREATE TABLE IF NOT EXISTS reviews"), "D1 表: reviews");
ok(schema.includes("CREATE TABLE IF NOT EXISTS submissions"), "D1 表: submissions");
ok(schema.includes("CREATE TABLE IF NOT EXISTS claims"), "D1 表: claims");
ok(fs.existsSync(__dirname + "/api-worker/admin.cjs"), "管理员 CLI 存在");
ok(fs.existsSync(__dirname + "/relaylens-home/assets/auth.js"), "共享登录组件存在");
ok(fs.existsSync(__dirname + "/relaylens-home/auth.html"), "OAuth 回跳落地页存在");
ok(fs.readFileSync(__dirname + "/build-relay.js", "utf8").includes('"auth.html"'), "auth.html 已列入 noindex");

ok(worker.includes("rateLimited(env, \"free:\" + ip, 60)"), "free rate 60/min/IP consistent");
ok(worker.includes("600)"), "pro rate 600/min/key");
ok(!worker.includes("7 * 86400e3"), "不再提供 7 天 Pro 试用(2026-10-22 决策)");
ok(worker.includes("auth/config"), "登录通道可用性探测端点(未配置如实返回 false)");

/* 2026-11-09 用户拍板:按注册页设计稿新增邮箱+密码注册;随后按用户反馈收紧为两步式
   (先验邮箱所有权再建号)。旧 POST /register(发 API Key)与一步式 /auth/register 均 410。 */
ok(worker.includes('if (ep === "register"'), "旧 API Key 注册仍精确 410(不被 /auth/register 误命中)");
ok(worker.includes('ep === "auth/login"'), "密码登录端点存在");
ok(worker.includes("PBKDF2") && worker.includes("passwordHash"), "密码用 PBKDF2 派生(不存明文)");
ok(worker.includes('rateLimited(env, "pwlogin:"'), "密码登录按邮箱限流防爆破");
ok(worker.includes("invalid_credentials"), "登录统一错误码,避免账号枚举");
ok(worker.includes("password: true"), "auth/config 声明密码通道可用");
ok(schema.includes("CREATE TABLE IF NOT EXISTS credentials"), "D1 表: credentials");
ok(schema.includes("password_hash TEXT NOT NULL"), "凭据表只存哈希与盐");

/* 两步式注册:注册码与登录码分表不串用,一步式入口必须关闭 */
ok(worker.includes('ep === "auth/register/start"') && worker.includes('ep === "auth/register/verify"'), "注册走发码 + 验码两步端点");
ok(worker.includes('ep === "auth/register"') && worker.includes("注册已升级为邮箱验证码两步式"), "一步式注册已停用(410)");
ok(worker.includes("register_codes") && worker.includes("email_codes"), "注册码与登录码分表校验");
ok(schema.includes("CREATE TABLE IF NOT EXISTS register_codes"), "D1 表: register_codes");
ok(worker.includes("consumeCode") && worker.includes("too_many_attempts"), "验证码错码计数与一次性消费");
ok(worker.includes("regmail:") && worker.includes("regverify:"), "发码按 IP、验码按邮箱双重限流");
ok(worker.includes("register: !!env.RESEND_API_KEY"), "auth/config 声明注册依赖邮件服务");
const authJs = fs.readFileSync(__dirname + "/relaylens-home/assets/auth.js", "utf8");
ok(authJs.includes("/auth/register/start") && authJs.includes("/auth/register/verify") && authJs.includes("/auth/login"), "前端接入两步式注册与密码登录");
ok(!authJs.includes('"/auth/register"'), "前端不再调用已停用的一步式注册");
ok(authJs.includes("rlRegStep2") && authJs.includes("rlRegVerify") && authJs.includes("rlRegResend"), "注册第二步:验证码输入/完成/重发");
ok(authJs.includes("pendingReg") && !authJs.includes('localStorage.setItem("rl_pending'), "待注册资料只留内存,不落本地存储");
ok(authJs.includes("cap.register === false"), "邮件服务未配置时如实禁用注册");
ok(authJs.includes("rl-mask") && authJs.includes("rl-tab") && authJs.includes("rl-line"), "注册页版式:深色品牌头/双 Tab/橙线");
ok(authJs.includes("rlEye") && authJs.includes("至少 6 位"), "密码可见切换与至少 6 位约束");
ok(authJs.includes("RL_GITHUB_SVG") && !authJs.includes("使用 Google 注册"), "第三方按钮用 GitHub(不用未配置的 Google)");
ok(authJs.includes("/auth/email/start") && authJs.includes("/auth/email/verify"), "邮箱验证码登录保留");
ok(authJs.includes("使用邮箱验证码登录"), "验证码作为次要入口保留");
ok(authJs.includes("注册后可评论、认领站点"), "文案适配本站(不照抄他站)");
ok(worker.includes("invalid_state") && worker.includes("/auth.html#session="), "OAuth state 校验 + 回跳 auth.html");
/* 2026-11-09 后台管理页:令牌登录 + 评论/入驻/认领三队列审核;noindex 进包,管控靠令牌与限流 */
ok(fs.existsSync(__dirname + "/relaylens-home/admin.html"), "后台管理页存在");
ok(fs.readFileSync(__dirname + "/build-relay.js", "utf8").includes('"admin.html"'), "admin.html 已列入 noindex(不进 sitemap)");
const adminHtml = fs.readFileSync(__dirname + "/relaylens-home/admin.html", "utf8");
ok(adminHtml.includes('var RL_API_BASE="";'), "后台页含 API 地址占位(构建期注入)");
ok(adminHtml.includes("X-Admin-Token") && adminHtml.includes("/admin/queue") && adminHtml.includes("/decision"), "后台页走令牌审核三队列");
ok(adminHtml.includes("sessionStorage") && !adminHtml.includes('localStorage.setItem("rl_admin'), "管理令牌只存会话不落盘");
ok(adminHtml.includes("不重启会用旧名单覆盖新数据") && adminHtml.includes("sites.yaml"), "后台如实声明站点数据走探针管线(防调度器覆盖事故)");
ok(worker.includes('rateLimited(env, "admin:"'), "admin 端点按 IP 限流,拖慢令牌在线爆破");
/* 2026-11-09 后台扩展:站点运营设置覆盖层 + 审核增强(实测字段不可写) */
for (const t of ["site_settings", "site_setting_changes", "admin_actions", "admin_config"])
  ok(schema.includes("CREATE TABLE IF NOT EXISTS " + t), "D1 表: " + t);
for (const ep of ["admin/stats", "admin/batch-decision", "admin/site-settings", "admin/site-settings/history",
  "admin/audit-log", "admin/config/reject-templates", "admin/probe-draft", "v1/site-settings"])
  ok(worker.includes(ep), "worker implements: " + ep);
ok(worker.includes("SETTING_FIELDS") && worker.includes("sanitizeSettings"), "站点设置走字段白名单(实测字段无写入口)");
ok(worker.includes("applyDecision") && worker.includes("logAction"), "单条与批量裁决复用同一逻辑并留痕");
ok(adminHtml.includes("站点设置") && adminHtml.includes("变更记录") && adminHtml.includes("审核历史"), "后台覆盖设置/变更/审核历史");
ok(adminHtml.includes("批量通过") && adminHtml.includes("编辑模板"), "审核支持批量与驳回理由模板");
ok(adminHtml.includes("实测字段一律只读") && adminHtml.includes("探针采集设置(草稿)"), "后台如实声明实测只读与探针草稿边界");
ok(adminHtml.includes("导出 site-settings.json") && adminHtml.includes("导出 sites.yaml 草稿"), "后台可导出前台消费 JSON 与探针 YAML 草稿");
ok(fs.existsSync(__dirname + "/relaylens-home/assets/site-settings.js"), "前台展示消费脚本存在");
ok(fs.readFileSync(__dirname + "/build-relay.js", "utf8").includes('src="assets/site-settings.js"'), "构建向前台注入展示消费脚本");
const settingsJs = fs.readFileSync(__dirname + "/relaylens-home/assets/site-settings.js", "utf8");
ok(settingsJs.includes("data-rl-bias") && settingsJs.includes("textContent"), "展示脚本只改展示、用 textContent 防注入");
ok(!settingsJs.includes("innerHTML"), "展示脚本不拼接 innerHTML");
ok(settingsJs.includes("api/v1/site-settings") && settingsJs.includes("data/site-settings.json"), "展示脚本 API 优先、静态导出兜底(后台保存即时生效)");
/* 2026-11-10 新站自动接入:三字段 → 加密排队 → 本机 agent 全流程 */
ok(schema.includes("CREATE TABLE IF NOT EXISTS onboard_sites") && schema.includes("key_enc TEXT NOT NULL"), "D1 表: onboard_sites(只存密文)");
for (const ep of ["admin/onboard/site", "onboard_key_not_configured", "encryptOnboardKey", "AES-GCM"])
  ok(worker.includes(ep), "worker implements: " + ep);
ok(adminHtml.includes("新增中转站") && adminHtml.includes("obWebsite") && adminHtml.includes("obBase") && adminHtml.includes("obKey"), "后台三字段表单齐全");
ok(adminHtml.includes('$("obKey").value = ""'), "提交后清除 DOM 里的明文 key");
ok(adminHtml.includes("auto-onboard.cjs --watch"), "页面如实告知本机代理需运行");
ok(adminHtml.includes("AES-256-GCM") && adminHtml.includes("绝不跑真实扣费的 billing"), "页面如实说明密钥加密与不扣费边界");
ok(fs.existsSync(__dirname + "/relaylens/probe/scripts/auto-onboard.cjs"), "本机自动接入代理存在");
ok(fs.readFileSync(__dirname + "/.gitignore", "utf8").includes("deploy/onboard.key"), "接入密钥文件已 gitignore");
ok(fs.readFileSync(__dirname + "/api-worker/node/server.mjs", "utf8").includes("ONBOARD_KEY"), "自托管适配层透传 ONBOARD_KEY");
ok(fs.readFileSync(__dirname + "/build-relay.js", "utf8").includes('file !== "api.html"'), "构建不启用已停用的 API Key 注册弹窗");
ok(worker.includes("CC BY 4.0"), "license field present");
ok(schema.includes("hash TEXT PRIMARY KEY"), "keys stored hashed only");

ok(api.includes("var RL_API_BASE="), "RL_API_BASE constant exists");
ok(api.includes("注册服务尚未上线"), "honest placeholder message when not deployed");

for (const t of ["batches", "rounds", "keys", "usage", "webhooks", "meta"]) ok(schema.includes("CREATE TABLE IF NOT EXISTS " + t), "D1 table: " + t);

const exporter = fs.readFileSync(__dirname + "/relaylens/probe/scripts/export-api-data.cjs", "utf8");
ok(exporter.includes("readOnly: true"), "exporter opens sqlite read-only");

ok(readme.includes("wrangler d1 create") && readme.includes("wrangler deploy") && readme.includes("export-api-data.cjs"), "README deploy steps complete");

console.log("api_contract: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);