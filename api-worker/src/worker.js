/**
 * RelayLens 数据导出 API — Cloudflare Worker + D1
 * 免费端点(无需鉴权): GET /api/v1/ranking | /v1/prices | /v1/blacklist | /v1/meta
 *   数据源 = GitHub Pages 静态 sites.json(与站内页面同源,Worker 只做过滤/瘦身)
 * Pro 端点(Bearer key): /api/v1/batches | /api/v1/receipts/{batchId} | /api/v1/webhooks(管理)
 * 账号: auth/* 邮箱验证码 / 两步式邮箱密码注册(先验邮箱所有权)/ 密码登录 / GitHub OAuth 首次登录即建号;
 *   POST /register(发 API Key)与一步式 POST /auth/register 均已停用(410)
 * 限速: 免费 60/min/IP;Pro 600/min/key(D1 计数器,按自然分钟窗口)
 * 所有响应含 updated / version / license 字段(CC BY 4.0)。
 */

const SITE_ORIGIN_DEFAULT = "https://jinchaoqiang0311.github.io/relaylens"; // 免费端点数据源(默认 GitHub Pages)
// 自托管(Node 适配层/阿里云)用 env.SITE_ORIGIN 指向本站静态数据(如 https://aipaihangbang.cn/relay),免跨境拉取;
// Cloudflare 部署在 wrangler.toml [vars] 里配 SITE_ORIGIN,两种目标共用本文件,业务逻辑零分叉。
const siteOrigin = (env) => env.SITE_ORIGIN || SITE_ORIGIN_DEFAULT;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token",
};

function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra },
  });
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/* 邮箱+密码注册(2026-11-09):PBKDF2-SHA256 + 每账号 16 字节随机盐。
   WebCrypto 在 Workers 与 Node22 都可用,不引第三方依赖、不存明文密码。 */
function hexToBytes(hex) { return Uint8Array.from(String(hex).match(/../g) || [], h => parseInt(h, 16)); }
function bytesToHex(b) { return [...b].map(x => x.toString(16).padStart(2, "0")).join(""); }
async function passwordHash(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations: 120000 }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}

function apiKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return "rl_" + [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}

/** 限速:usage 表按 (subject, minute) 计数。超限返回 true */
async function rateLimited(env, subject, limit) {
  const minute = new Date().toISOString().slice(0, 16); // 精确到分钟
  const row = await env.DB.prepare(
    `INSERT INTO usage(subject, minute, n) VALUES(?,?,1)
     ON CONFLICT(subject,minute) DO UPDATE SET n = n + 1 RETURNING n`
  ).bind(subject, minute).first();
  return (row?.n ?? 1) > limit;
}

/* 邮件验证码统一发送(2026-11-09):注册码与登录码主题分开,避免用户混淆。
   RESEND_API_URL 可在自托管/本地回归里指向模拟端点,默认仍走 Resend 官方地址。 */
async function sendCodeMail(env, email, code, purpose) {
  const isReg = purpose === "register";
  const subject = isReg ? "RelayLens 注册验证码" : "RelayLens 登录验证码";
  const text = (isReg ? "你正在注册 RelayLens 账号,验证码:" : "验证码:") + code
    + "\n10 分钟内有效。若非本人操作请忽略。";
  const mr = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM || "RelayLens <noreply@relaylens.dev>", to: [email], subject, text }),
  });
  return mr.ok;
}

/* 验证码校验 + 一次性消费:两张码表结构相同,逻辑只写一份(表名走白名单,不接受外部输入)。
   错码原子递增 attempts,5 次上限;码正确即删除,重放同码必然 code_not_found。 */
async function consumeCode(env, table, email, code) {
  if (!["email_codes", "register_codes"].includes(table)) return "code_not_found";
  const row = await env.DB.prepare(`SELECT code, expires_at, attempts FROM ${table} WHERE email=?`).bind(email).first();
  if (!row) return "code_not_found";
  if (row.attempts >= 5) return "too_many_attempts";
  if (new Date(row.expires_at) < new Date()) return "code_expired";
  if (row.code !== code) {
    await env.DB.prepare(`UPDATE ${table} SET attempts = attempts + 1 WHERE email=?`).bind(email).run();
    const cur = await env.DB.prepare(`SELECT attempts FROM ${table} WHERE email=?`).bind(email).first();
    return (cur?.attempts ?? 0) >= 5 ? "too_many_attempts" : "code_mismatch";
  }
  await env.DB.prepare(`DELETE FROM ${table} WHERE email=?`).bind(email).run();
  return null;
}
const CODE_ERR_STATUS = { code_not_found: 400, code_expired: 400, code_mismatch: 400, too_many_attempts: 429 };

/* 密码账号落库:邮箱验证码通过后调用;与验证码/OAuth 建号共用 users(provider=email, identity=邮箱),
   不制造重复账号。明文密码只参与 PBKDF2 派生,绝不落库、绝不进日志。 */
async function createPasswordAccount(env, email, password, display) {
  const taken = await env.DB.prepare(`SELECT email FROM credentials WHERE email=?`).bind(email).first();
  if (taken) return { error: "email_taken", status: 409 };
  let u = await env.DB.prepare(`SELECT id, display FROM users WHERE provider='email' AND identity=?`).bind(email).first();
  const uid = u?.id ?? crypto.randomUUID();
  if (!u) await env.DB.prepare(`INSERT INTO users(id,provider,identity,display,created_at) VALUES(?,?,?,?,?)`)
    .bind(uid, "email", email, display, new Date().toISOString()).run();
  else if (display && !u.display) await env.DB.prepare(`UPDATE users SET display=? WHERE id=?`).bind(display, uid).run();
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await passwordHash(password, salt);
  await env.DB.prepare(`INSERT INTO credentials(email,user_id,salt,password_hash,created_at) VALUES(?,?,?,?,?)`)
    .bind(email, uid, salt, hash, new Date().toISOString()).run();
  return { session: await newSession(env, uid, "email", display || u?.display || null) };
}

/** 免费端点:拉静态 sites.json 并按查询参数过滤/瘦身 */
async function freeEndpoint(url, request, env, ctx) {
  const cache = caches.default;
  const ck = new Request(url.toString(), { method: "GET" });
  let payload = await cache.match(ck);
  if (!payload) {
    const r = await fetch(siteOrigin(env) + "/data/sites.json");
    if (!r.ok) return json({ error: "upstream_unavailable" }, 502);
    payload = new Response(r.body, r);
    payload.headers.set("Cache-Control", "public, max-age=300");
    ctx.waitUntil(cache.put(ck, payload.clone()));
  }
  const data = await payload.json();
  const meta = {
    updated: data.meta?.updated ?? null,
    version: data.meta?.weightsVersion ?? null,
    license: "CC BY 4.0",
  };
  const ep = url.pathname.replace(/\/+$/, "").split("/").pop();
  const qp = url.searchParams;

  if (ep === "meta") return json({ ...meta, sites: data.realSites?.length ?? 0, reference: data.referenceSites?.length ?? 0 });

  if (ep === "ranking") {
    const scene = qp.get("scene") || "all";
    const model = qp.get("model");
    const fields = (qp.get("fields") || "").split(",").map(s => s.trim()).filter(Boolean);
    let rows = (data.realSites ?? []).filter(s => !model || (s.models ?? []).includes(model));
    if (fields.length) rows = rows.map(s => Object.fromEntries(Object.entries(s).filter(([k]) => fields.includes(k))));
    return json({ ...meta, scene, count: rows.length, sites: rows });
  }

  if (ep === "prices") {
    const model = qp.get("model");
    const honestOnly = qp.get("honest_only") === "true";
    /* sites.json 的报价行在 compare.tabs[].rows(每模型一个 tab),顶层没有 compare.rows。
       旧代码拿到 compare 对象后对 honest_only 调 .filter → 500。 */
    const rows = [];
    for (const tab of data.compare?.tabs ?? []) {
      for (const r of tab.rows ?? []) {
        const { channels, ...rest } = r; // channels 体量大,公开端点不下发
        rows.push({ model: tab.key ?? tab.name ?? null, ...rest });
      }
    }
    let out = rows;
    if (model) {
      const q = model.toLowerCase();
      out = out.filter(r => String(r.model ?? "").toLowerCase().includes(q));
    }
    if (honestOnly) out = out.filter(r => (r.dev ?? 99) <= 1);
    return json({ ...meta, unit: data.compare?.unit ?? null, count: out.length, prices: out });
  }

  if (ep === "blacklist") {
    /* sites.json 没有 blacklist 键;风险名单来自 realSites 的复核信号,
       措辞保持「风险复核信号,非终局定论」。 */
    const state = qp.get("state");
    let rows = (data.realSites ?? [])
      .filter(s => s.status === "r" || s.status === "red")
      .map(s => ({ site: s.name, state: "review", status: s.status, signal: s.signal ?? null, dev: s.dev ?? null }));
    if (state) rows = rows.filter(r => r.state === state || r.status === state);
    return json({ ...meta, count: rows.length, note: "来自实测复核信号,非终局定论", blacklist: rows });
  }

  return json({ error: "not_found" }, 404);
}

/** Pro 端点鉴权 + 配额。返回 {tier} 或错误 Response */
async function authPro(request, env) {
  const m = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return { err: json({ error: "missing_bearer_key" }, 401) };
  const hash = await sha256hex(m[1].trim());
  const key = await env.DB.prepare(
    `SELECT hash, tier, trial_until FROM keys WHERE hash = ?`
  ).bind(hash).first();
  if (!key) return { err: json({ error: "invalid_key" }, 401) };
  let tier = key.tier;
  if (tier === "free" && key.trial_until && new Date(key.trial_until) > new Date()) tier = "pro"; // 7天试用窗口
  if (request.method !== "GET" && tier !== "pro") return { err: json({ error: "pro_required" }, 403) };
  return { tier };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, "");

    if (!p.includes("/api/")) return json({ error: "not_found" }, 404);
    const ep = p.split("/api/")[1];

    /* API Key 发放已停用(2026-10-22「数据全开放、Pro 订阅停用」决策):
       站内数据无需 Key 即可查看,不再发 Key、不再提供 Pro 试用。
       用户账号体系走下方 auth/* —— 邮箱验证码 / GitHub OAuth 登录即自动建号。
       必须在 ep 解析之后按精确端点判断,否则任意 /xxx/register 都会被误判成 410。 */
    if (ep === "register" && request.method === "POST") {
      return json({ error: "deprecated", note: "数据已全开放,不再发放 API Key;查看数据无需注册" }, 410);
    }
    /* 回调地址必须落在当前实际挂载前缀下(根级 /api/ 或 /relay/api/),不能硬编码根级:
       主站 rewrite 规则 rewrite ^/api/(.*) /index.php?... 会在 location 匹配前改写根级 /api/,
       自托管只能挂 /relay/api/;两种部署共用本文件,故按请求路径推导。 */
    const apiRoot = p.slice(0, p.indexOf("/api/") + "/api/".length);

    /* ===== 账号:邮箱验证码 + GitHub OAuth ===== */
    if (ep === "auth/email/start" && request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      if (await rateLimited(env, "mail:" + ip, 3)) return json({ error: "rate_limited" }, 429);
      let email = ""; try { email = String((await request.json())?.email || "").trim().toLowerCase(); } catch {}
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "invalid_email" }, 400);
      if (!env.RESEND_API_KEY) return json({ error: "email_provider_not_configured", hint: "部署侧 wrangler secret put RESEND_API_KEY(Resend 免费层 3000 封/月)" }, 503);
      // CSPRNG:验证码不能由 Math.random() 生成(可预测),用 WebCrypto(Workers/Node22 均可用)
      const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      const exp = new Date(Date.now() + 10 * 60e3).toISOString();
      await env.DB.prepare(`INSERT OR REPLACE INTO email_codes(email, code, expires_at, attempts) VALUES(?,?,?,0)`)
        .bind(email, code, exp).run();
      if (!await sendCodeMail(env, email, code, "login")) return json({ error: "mail_send_failed" }, 502);
      return json({ sent: true, hint: "验证码已发送,10 分钟内有效" });
    }

    if (ep === "auth/email/verify" && request.method === "POST") {
      let email = "", code = "", display = null;
      try { const b = await request.json(); email = String(b?.email || "").trim().toLowerCase(); code = String(b?.code || "").trim(); display = b?.display ?? null; } catch {}
      /* 按邮箱限流:6 位数字验证码必须挡住并发爆破(仅按 IP 限流可换 IP 绕过) */
      if (await rateLimited(env, "verify:" + (email || "?"), 10)) return json({ error: "rate_limited" }, 429);
      const ce = await consumeCode(env, "email_codes", email, code);
      if (ce) return json({ error: ce }, CODE_ERR_STATUS[ce]);
      const sess = await upsertUserAndSession(env, "email", email, display);
      return json(sess);
    }

    /* ===== 邮箱 + 密码注册(2026-11-09):两步式,先验邮箱所有权再建号 =====
       用户反馈「为什么注册不要邮箱验证码」后收紧:一步式 POST /auth/register 已停用(410),
       改走 /auth/register/start 发码 → /auth/register/verify 校验通过才落 credentials。
       注册码与登录码分表(register_codes / email_codes),同一邮箱两种用途互不串码。
       昵称/密码不落服务端待办表:由前端在弹窗闭包里带到第二步,服务端不暂存明文密码。 */
    if (ep === "auth/register" && request.method === "POST") {
      return json({ error: "deprecated", note: "注册已升级为邮箱验证码两步式:先 /auth/register/start,再 /auth/register/verify" }, 410);
    }

    if (ep === "auth/register/start" && request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      let b = {}; try { b = await request.json(); } catch {}
      const email = String(b?.email || "").trim().toLowerCase();
      const password = String(b?.password || "");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "invalid_email" }, 400);
      if (password.length < 6 || password.length > 128) return json({ error: "weak_password" }, 400);
      if (!env.RESEND_API_KEY) return json({ error: "email_provider_not_configured" }, 503);
      const taken = await env.DB.prepare(`SELECT email FROM credentials WHERE email=?`).bind(email).first();
      if (taken) return json({ error: "email_taken" }, 409);
      /* 限流放在基础校验之后:格式填错/已注册不该消耗发信配额,
         否则同 IP(NAT 出口)下正常用户会被一串无效请求挤掉。 */
      if (await rateLimited(env, "regmail:" + ip, 3)) return json({ error: "rate_limited" }, 429);
      const code = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
      const exp = new Date(Date.now() + 10 * 60e3).toISOString();
      await env.DB.prepare(`INSERT OR REPLACE INTO register_codes(email, code, expires_at, attempts) VALUES(?,?,?,0)`)
        .bind(email, code, exp).run();
      if (!await sendCodeMail(env, email, code, "register")) return json({ error: "mail_send_failed" }, 502);
      return json({ sent: true, hint: "注册验证码已发送,10 分钟内有效" });
    }

    if (ep === "auth/register/verify" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const email = String(b?.email || "").trim().toLowerCase();
      const code = String(b?.code || "").trim();
      const password = String(b?.password || "");
      const display = String(b?.display ?? b?.nickname ?? "").trim().slice(0, 32) || null;
      if (await rateLimited(env, "regverify:" + (email || "?"), 10)) return json({ error: "rate_limited" }, 429);
      /* 字段校验放在消费验证码之前:填错不该让用户重新收一封邮件。
         没有有效 register_codes 记录就绝不会走到建号,防止绕过 start 抢注他人邮箱。 */
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "invalid_email" }, 400);
      if (password.length < 6 || password.length > 128) return json({ error: "weak_password" }, 400);
      const taken = await env.DB.prepare(`SELECT email FROM credentials WHERE email=?`).bind(email).first();
      if (taken) return json({ error: "email_taken" }, 409);
      const ce = await consumeCode(env, "register_codes", email, code);
      if (ce) return json({ error: ce }, CODE_ERR_STATUS[ce]);
      const made = await createPasswordAccount(env, email, password, display);
      if (made.error) return json({ error: made.error }, made.status);
      return json(made.session, 201);
    }

    if (ep === "auth/login" && request.method === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const email = String(b?.email || "").trim().toLowerCase();
      const password = String(b?.password || "");
      if (await rateLimited(env, "pwlogin:" + (email || "?"), 10)) return json({ error: "rate_limited" }, 429);
      const c = await env.DB.prepare(`SELECT user_id, salt, password_hash FROM credentials WHERE email=?`).bind(email).first();
      /* 统一错误码,不区分「邮箱不存在」与「密码错误」,避免账号枚举 */
      if (!c) return json({ error: "invalid_credentials" }, 401);
      const hash = await passwordHash(password, c.salt);
      let diff = hash.length ^ String(c.password_hash).length;
      for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ String(c.password_hash).charCodeAt(i);
      if (diff !== 0) return json({ error: "invalid_credentials" }, 401);
      const u = await env.DB.prepare(`SELECT display FROM users WHERE id=?`).bind(c.user_id).first();
      return json(await newSession(env, c.user_id, "email", u?.display ?? null));
    }

    /* 登录通道可用性(只读):前端据此禁用未配置的按钮,不让人点了才吃到 503 */
    if (ep === "auth/config" && request.method === "GET") {
      return json({
        email: !!env.RESEND_API_KEY,
        password: true,
        register: !!env.RESEND_API_KEY,
        github: !!(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
        note: "未配置的通道返回 false;注册需邮箱验证码,邮件服务未配置时前端禁用注册按钮",
      });
    }

    if (ep === "auth/github/start") {
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return json({ error: "github_oauth_not_configured" }, 503);
      const redirect = new URL("https://github.com/login/oauth/authorize");
      redirect.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
      redirect.searchParams.set("redirect_uri", new URL(apiRoot + "auth/github/callback", url).toString());
      redirect.searchParams.set("scope", "read:user");
      // 无状态 CSRF 防护:nonce + 时间戳 + 由 client_secret 派生的摘要;
      // 回调校验 10 分钟有效期,防止合法 state 被长期重放(不落库,两种运行时通用)
      const nonce = crypto.randomUUID(), ts = Date.now();
      const mac = (await sha256hex(nonce + ":" + ts + ":" + env.GITHUB_CLIENT_SECRET)).slice(0, 24);
      redirect.searchParams.set("state", nonce + "." + ts + "." + mac);
      return new Response(null, { status: 302, headers: { Location: redirect.toString(), ...CORS } });
    }

    if (ep === "auth/github/callback" && request.method === "GET") {
      if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return json({ error: "github_oauth_not_configured" }, 503);
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (!code || !state) return json({ error: "missing_code" }, 400);
      const [nonce, ts, mac] = state.split(".");
      const fresh = /^\d+$/.test(ts || "") && Date.now() - Number(ts) <= 10 * 60e3 && Date.now() - Number(ts) >= -60e3;
      const expect = nonce && ts ? (await sha256hex(nonce + ":" + ts + ":" + env.GITHUB_CLIENT_SECRET)).slice(0, 24) : "";
      if (!nonce || !mac || !fresh || mac !== expect) return json({ error: "invalid_state" }, 400);
      const callbackUri = new URL(apiRoot + "auth/github/callback", url).toString();
      const tr = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: callbackUri }),
      });
      const tj = await tr.json().catch(() => ({}));
      if (!tj.access_token) return json({ error: "oauth_exchange_failed" }, 401);
      const ur = await fetch("https://api.github.com/user", { headers: { Authorization: "Bearer " + tj.access_token, "User-Agent": "RelayLens-API" } });
      const uj = await ur.json().catch(() => ({}));
      if (!uj.id) return json({ error: "github_profile_failed" }, 401);
      const sess = await upsertUserAndSession(env, "github", String(uj.id), uj.login ?? null);
      // 回跳前端:token 放 fragment(#),不会进服务器日志;落地页是 auth.html(不是 api.html)
      const front = (env.FRONTEND_ORIGIN || siteOrigin(env)).replace(/\/+$/, "");
      return new Response(null, { status: 302, headers: { Location: front + "/auth.html#session=" + sess.token, ...CORS } });
    }

    if (ep === "auth/me" && request.method === "GET") {
      const s = await sessionUser(env, request);
      if (!s) return json({ error: "unauthorized" }, 401);
      return json(s);
    }

    /* ===== 用户评论(自由五星,先审后发) ===== */
    if (ep === "reviews" && request.method === "POST") {
      const s = await sessionUser(env, request);
      if (!s) return json({ error: "login_required" }, 401);
      let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const site = String(body?.site || "").trim();
      const stars = Number(body?.stars);
      const text = String(body?.text || "").trim();
      if (!site) return json({ error: "site_required" }, 400);
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) return json({ error: "stars_1_to_5" }, 400);
      if (text.length < 10) return json({ error: "text_too_short" }, 400);
      if (text.length > 2000) return json({ error: "text_too_long" }, 400);
      // 一人一站一评:已有评论则覆盖更新,并重新进入待审(防刷分;历史版本不留)
      const dup = await env.DB.prepare(`SELECT id FROM reviews WHERE site=? AND user_id=?`).bind(site, s.user_id).first();
      const id = dup?.id ?? crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO reviews(id,site,user_id,stars,text,status,created_at)
         VALUES(?,?,?,?,?,'pending',?)
         ON CONFLICT(site,user_id) DO UPDATE SET stars=excluded.stars, text=excluded.text, status='pending', created_at=excluded.created_at, reviewed_at=NULL, reject_reason=NULL`
      ).bind(id, site, s.user_id, stars, text, new Date().toISOString()).run();
      return json({ id, status: "pending", note: "先审后发:审核通过后公开显示" }, 201);
    }

    if (ep.startsWith("v1/reviews/") && request.method === "GET") {
      const site = decodeURIComponent(ep.split("/")[2] || "");
      const rows = await env.DB.prepare(
        `SELECT r.stars, r.text, r.created_at, COALESCE(u.display,'匿名用户') display, r.station_reply, r.replied_at
         FROM reviews r LEFT JOIN users u ON u.id=r.user_id
         WHERE r.site=? AND r.status='published' ORDER BY r.created_at DESC LIMIT 100`
      ).bind(site).all();
      const list = rows.results ?? [];
      const avg = list.length ? Math.round(list.reduce((s, x) => s + x.stars, 0) / list.length * 10) / 10 : null;
      return json({ version: await dataVersion(env), license: "CC BY 4.0", count: list.length, avg_stars: avg, note: "用户主观评分,与本站实测评分分开呈现,不参与综合分", reviews: list });
    }

    /* ===== 站点认领(域名 token 验证) ===== */
    if (ep === "claim/apply" && request.method === "POST") {
      const s = await sessionUser(env, request);
      if (!s) return json({ error: "login_required" }, 401);
      let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const site = String(body?.site || body?.domain || "").trim(), domain = String(body?.domain || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (!site || !domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return json({ error: "site_and_domain_required" }, 400);
      const existing = await env.DB.prepare(`SELECT id, status FROM claims WHERE site=? AND user_id=?`).bind(site, s.user_id).first();
      if (existing && existing.status === "verified") return json({ error: "already_claimed" }, 409);
      const id = existing?.id ?? crypto.randomUUID();
      const token = "rl-claim-" + [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, "0")).join("");
      await env.DB.prepare(
        `INSERT INTO claims(id,site,user_id,domain,token,status,created_at) VALUES(?,?,?,?,?,'pending',?)
         ON CONFLICT(id) DO UPDATE SET token=excluded.token, domain=excluded.domain, status='pending'`
      ).bind(id, site, s.user_id, domain, token, new Date().toISOString()).run();
      return json({
        id, token,
        verify_url: "https://" + domain + "/.well-known/relaylens-claim.txt",
        instruction: `在 https://${domain}/.well-known/relaylens-claim.txt 放置内容(纯文本,仅此 token):${token}\n放好后调用 /api/claim/verify?id=${id} 自动验证;管理员复核通过后获得站方身份`,
      }, 201);
    }

    if (ep === "claim/verify" && request.method === "GET") {
      const id = url.searchParams.get("id");
      const row = await env.DB.prepare(`SELECT id, site, domain, token, status, user_id FROM claims WHERE id=?`).bind(id || "").first();
      if (!row) return json({ error: "not_found" }, 404);
      if (row.status === "verified") return json({ status: "verified" });
      let content = "";
      try {
        const fr = await fetch("https://" + row.domain + "/.well-known/relaylens-claim.txt", { signal: AbortSignal.timeout(10_000) });
        content = (await fr.text()).trim();
      } catch { return json({ error: "fetch_failed", hint: "无法读取验证文件,确认已上传且可公网访问" }, 400); }
      if (content !== row.token) return json({ error: "token_mismatch", hint: "文件内容须与 token 完全一致" }, 400);
      await env.DB.prepare(`UPDATE claims SET status='verified', verified_at=? WHERE id=?`).bind(new Date().toISOString(), id).run();
      return json({ status: "verified", note: "域名验证通过,待管理员复核后生效站方身份" });
    }

    /* ===== 收录申请(对接 probe onboard 管线) ===== */
    if (ep === "submit/onboarding" && request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      if (await rateLimited(env, "submit:" + ip, 3)) return json({ error: "rate_limited" }, 429);
      let payload; try { payload = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      // onboarding.schema.json v1.0.0 实际结构:site_name + domain(顶层),phase/status/submittedAt 由页面组装
      if (!payload?.site_name || !payload?.domain) return json({ error: "site_name_and_domain_required", schema: "onboarding.schema.json v1.0.0" }, 400);
      const id = crypto.randomUUID();
      await env.DB.prepare(`INSERT INTO submissions(id, kind, payload, status, created_at) VALUES(?, 'onboarding', ?, 'pending', ?)`)
        .bind(id, JSON.stringify(payload), new Date().toISOString()).run();
      return json({ id, status: "pending", note: "72 小时内答复;审核进度可凭此 id 查询" }, 201);
    }

    /* 认领申请匿名通道:入队后管理员人工核验并发放验证 token(与登录用户 /claim/apply 自动验证并行) */
    if (ep === "submit/claim" && request.method === "POST") {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      if (await rateLimited(env, "submit:" + ip, 3)) return json({ error: "rate_limited" }, 429);
      let payload; try { payload = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      // 前端 schema v1.0.0 用 site_domain,早期接口用 domain;两者都收,入库存原始 payload
      const domain = payload?.domain || payload?.site_domain;
      if (!domain) return json({ error: "domain_required" }, 400);
      const id = crypto.randomUUID();
      await env.DB.prepare(`INSERT INTO submissions(id, kind, payload, status, created_at) VALUES(?, 'claim', ?, 'pending', ?)`)
        .bind(id, JSON.stringify(payload), new Date().toISOString()).run();
      return json({ id, status: "pending", note: "管理员核验后将通过页面预留邮箱联系并发放验证 token" }, 201);
    }

    if (ep === "submit/status" && request.method === "GET") {
      const id = url.searchParams.get("id");
      const row = await env.DB.prepare(`SELECT id, kind, status, created_at, decided_at, decision_reason FROM submissions WHERE id=?`).bind(id || "").first();
      if (!row) return json({ error: "not_found" }, 404);
      return json(row);
    }

    /* ===== 管理后台(X-Admin-Token):三队列审核 + 站点运营设置覆盖层(2026-11-09) =====
       sites.json 的实测字段一律不开放写入口;运营/展示/探针草稿存独立表,逐字段留变更日志。 */
    if (ep.startsWith("admin/")) {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      /* 管理令牌是后台唯一访问控制:按 IP 限速拖慢在线爆破(60/min 足够人工管理节奏) */
      if (await rateLimited(env, "admin:" + ip, 60)) return json({ error: "rate_limited" }, 429);
      if (!env.ADMIN_TOKEN || request.headers.get("X-Admin-Token") !== env.ADMIN_TOKEN)
        return json({ error: "admin_only" }, 403);
      const QUEUE_TABLES = { reviews: "reviews", submissions: "submissions", claims: "claims" };

      if (ep === "admin/queue" && request.method === "GET") {
        const type = url.searchParams.get("type") || "reviews", st = url.searchParams.get("status") || "pending";
        const table = QUEUE_TABLES[type];
        if (!table) return json({ error: "invalid_type" }, 400);
        const rows = await env.DB.prepare(`SELECT * FROM ${table} WHERE status=? ORDER BY created_at DESC LIMIT 200`).bind(st).all();
        return json({ type, status: st, count: (rows.results ?? []).length, items: rows.results ?? [] });
      }

      if (ep === "admin/stats" && request.method === "GET") {
        const pending = {};
        for (const [type, table] of Object.entries(QUEUE_TABLES)) {
          const r = await env.DB.prepare(`SELECT COUNT(*) n FROM ${table} WHERE status='pending'`).first();
          pending[type] = r?.n ?? 0;
        }
        const sc = await env.DB.prepare(`SELECT COUNT(*) n FROM site_settings`).first();
        return json({ pending, site_settings: sc?.n ?? 0, generated_at: new Date().toISOString() });
      }

      const dec = ep.match(/^admin\/(reviews|submissions|claims)\/([^/]+)\/decision$/);
      if (dec && request.method === "POST") {
        let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
        const approve = !!body?.approve, reason = String(body?.reason || "").slice(0, 300) || null;
        const out = await applyDecision(env, dec[1], dec[2], approve, reason);
        if (out.error) return json({ error: out.error }, out.status);
        await logAction(env, "decision", dec[1], dec[2], { approve, reason });
        return json(out.body);
      }

      if (ep === "admin/batch-decision" && request.method === "POST") {
        let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
        const table = QUEUE_TABLES[body?.type];
        const ids = Array.isArray(body?.ids) ? body.ids.slice(0, 50) : [];
        if (!table || !ids.length) return json({ error: "invalid_batch" }, 400);
        const approve = !!body.approve, reason = String(body.reason || "").slice(0, 300) || null;
        const done = [], failed = [];
        for (const id of ids) {
          const out = await applyDecision(env, table, String(id), approve, reason);
          if (out.error) failed.push({ id, error: out.error }); else done.push(id);
        }
        await logAction(env, "batch_decision", table, null, { approve, reason, done: done.length, failed: failed.length });
        return json({ ok: true, done, failed });
      }

      /* --- 站点设置覆盖层:全量读 / 单站保存(字段级 diff 留痕) --- */
      if (ep === "admin/site-settings" && request.method === "GET") {
        return json({ settings: await allSiteSettings(env), note: "运营声明字段,与 sites.json 实测数据分开;不含任何密钥" });
      }
      if (ep === "admin/site-settings" && request.method === "PUT") {
        let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
        const site = String(body?.site || "").trim();
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(site)) return json({ error: "invalid_site" }, 400);
        const oldRow = await env.DB.prepare(`SELECT payload FROM site_settings WHERE site=?`).bind(site).first();
        let old = {}; try { old = JSON.parse(oldRow?.payload || "{}"); } catch {}
        const next = sanitizeSettings(body?.payload);
        const before = flatSettings(old), after = flatSettings(next);
        const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
        const now = new Date().toISOString();
        let changed = 0;
        for (const k of keys) {
          if ((before[k] ?? "") === (after[k] ?? "")) continue;
          await env.DB.prepare(`INSERT INTO site_setting_changes(id,site,field,old_value,new_value,changed_at,actor) VALUES(?,?,?,?,?,?,?)`)
            .bind(crypto.randomUUID(), site, k, before[k] ?? null, after[k] ?? null, now, "admin").run();
          changed++;
        }
        await env.DB.prepare(`INSERT INTO site_settings(site,payload,updated_at,updated_by) VALUES(?,?,?,'admin')
          ON CONFLICT(site) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at`)
          .bind(site, JSON.stringify(next), now).run();
        await logAction(env, "settings_save", "site", site, { changed });
        return json({ ok: true, site, changed, updated_at: now });
      }
      if (ep === "admin/site-settings/history" && request.method === "GET") {
        const site = url.searchParams.get("site");
        const rows = site
          ? await env.DB.prepare(`SELECT * FROM site_setting_changes WHERE site=? ORDER BY changed_at DESC LIMIT 200`).bind(site).all()
          : await env.DB.prepare(`SELECT * FROM site_setting_changes ORDER BY changed_at DESC LIMIT 200`).all();
        return json({ count: (rows.results ?? []).length, items: rows.results ?? [] });
      }
      if (ep === "admin/audit-log" && request.method === "GET") {
        const rows = await env.DB.prepare(`SELECT * FROM admin_actions ORDER BY created_at DESC LIMIT 200`).all();
        return json({ count: (rows.results ?? []).length, items: rows.results ?? [] });
      }
      if (ep === "admin/config/reject-templates") {
        if (request.method === "GET") return json({ templates: await rejectTemplates(env) });
        if (request.method === "PUT") {
          let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
          const arr = Array.isArray(body?.templates)
            ? body.templates.map(x => String(x).slice(0, 120)).filter(Boolean).slice(0, 20) : null;
          if (!arr) return json({ error: "invalid_templates" }, 400);
          await env.DB.prepare(`INSERT INTO admin_config(k,v,updated_at) VALUES('reject_templates',?,?)
            ON CONFLICT(k) DO UPDATE SET v=excluded.v, updated_at=excluded.updated_at`)
            .bind(JSON.stringify(arr), new Date().toISOString()).run();
          return json({ ok: true, templates: arr });
        }
      }
      /* 探针配置草稿:服务器上没有 probe 管线,这里只导出 YAML,不假装能重启调度器 */
      if (ep === "admin/probe-draft" && request.method === "GET") {
        return new Response(probeDraft(await allSiteSettings(env)), {
          headers: { "Content-Type": "text/plain; charset=utf-8", ...CORS,
            "Content-Disposition": 'attachment; filename="sites.draft.yaml"' },
        });
      }

      /* --- 新站自动接入:后台三字段提交 → 加密排队 → 本机 agent 领取 --- */
      if (ep === "admin/onboard/site" && request.method === "POST") {
        let b = {}; try { b = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
        const website = String(b?.website || "").trim().replace(/\/+$/, "");
        const baseUrl = String(b?.base_url || "").trim().replace(/\/+$/, "");
        const apiKey = String(b?.api_key || "").trim();
        if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(website)) return json({ error: "invalid_website" }, 400);
        if (!/^https:\/\/[^\s/]+\.[^\s/]+/.test(baseUrl)) return json({ error: "invalid_base_url" }, 400);
        if (apiKey.length < 8 || apiKey.length > 512) return json({ error: "invalid_api_key" }, 400);
        if (!env.ONBOARD_KEY) return json({ error: "onboard_key_not_configured" }, 503);
        const enc = await encryptOnboardKey(env, apiKey);
        if (!enc) return json({ error: "onboard_key_not_configured" }, 503);
        const dup = await env.DB.prepare(`SELECT id FROM onboard_sites WHERE base_url=? AND status IN ('pending','claimed','applied')`).bind(baseUrl).first();
        if (dup) return json({ error: "already_queued", id: dup.id }, 409);
        const id = "OB-" + Date.now().toString(36) + "-" + [...crypto.getRandomValues(new Uint8Array(3))].map(x => x.toString(16).padStart(2, "0")).join("");
        await env.DB.prepare(`INSERT INTO onboard_sites(id,website,base_url,key_enc,status,created_at) VALUES(?,?,?,?,'pending',?)`)
          .bind(id, website, baseUrl, enc, new Date().toISOString()).run();
        return json({ ok: true, id, status: "pending", note: "已排队;本机 agent 领取后自动采集、同步、发布" }, 201);
      }
      if (ep === "admin/onboard/site" && request.method === "GET") {
        const st = url.searchParams.get("status");
        const cols = "id,website,base_url,site_name,parser,status,created_at,applied_at,last_error";
        const rows = st
          ? await env.DB.prepare(`SELECT ${cols} FROM onboard_sites WHERE status=? ORDER BY created_at DESC LIMIT 100`).bind(st).all()
          : await env.DB.prepare(`SELECT ${cols} FROM onboard_sites ORDER BY created_at DESC LIMIT 100`).all();
        return json({ count: (rows.results ?? []).length, items: rows.results ?? [], note: "列表不含 API Key;密文只由 agent 领取端点下发" });
      }
      const ob = ep.match(/^admin\/onboard\/site\/([^/]+)(\/key|\/status)?$/);
      if (ob) {
        const id = ob[1], act = ob[2] || "";
        const row = await env.DB.prepare(`SELECT * FROM onboard_sites WHERE id=?`).bind(id).first();
        if (!row) return json({ error: "not_found" }, 404);
        if (act === "/key" && request.method === "GET") {
          await env.DB.prepare(`UPDATE onboard_sites SET status='claimed' WHERE id=? AND status='pending'`).bind(id).run();
          return json({ id, key_enc: row.key_enc, website: row.website, base_url: row.base_url });
        }
        if (act === "/status" && request.method === "POST") {
          let b = {}; try { b = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
          const status = ["pending", "claimed", "applied", "failed"].includes(b?.status) ? b.status : null;
          if (!status) return json({ error: "invalid_status" }, 400);
          await env.DB.prepare(`UPDATE onboard_sites SET status=?, site_name=?, parser=?, applied_at=?, last_error=? WHERE id=?`)
            .bind(status, String(b?.site_name || row.site_name || "").slice(0, 64) || null,
              String(b?.parser || row.parser || "").slice(0, 32) || null,
              status === "applied" ? new Date().toISOString() : row.applied_at,
              String(b?.error || "").slice(0, 500) || null, id).run();
          return json({ ok: true, id, status });
        }
        if (!act && request.method === "DELETE") {
          await env.DB.prepare(`DELETE FROM onboard_sites WHERE id=?`).bind(id).run();
          return json({ ok: true, id, deleted: true });
        }
      }
      return json({ error: "not_found" }, 404);
    }

    /* 免费端点(+ 站点运营设置公开只读视图:前台展示字段由此消费,不含令牌与密钥) */
    if (["v1/ranking", "v1/prices", "v1/blacklist", "v1/meta", "v1/site-settings"].includes(ep)) {
      const ip = request.headers.get("CF-Connecting-IP") || "?";
      if (await rateLimited(env, "free:" + ip, 60)) return json({ error: "rate_limited", limit: "60/min" }, 429);
      if (ep === "v1/site-settings") return json({
        settings: await allSiteSettings(env),
        note: "运营声明字段(只读),与实测数据分开;实测数据见 /data/sites.json,写入需管理员令牌",
      });
      return freeEndpoint(url, request, env, ctx);
    }

    /* Pro 端点 */
    const auth = await authPro(request, env);
    if (auth.err) return auth.err;
    if (await rateLimited(env, "pro:" + auth.tier + ":" + (request.headers.get("Authorization") || "").slice(-8), 600))
      return json({ error: "rate_limited", limit: "600/min" }, 429);

    if (ep === "v1/batches" && request.method === "GET") {
      const site = url.searchParams.get("site");
      if (!site) return json({ error: "site_required" }, 400);
      const since = url.searchParams.get("since");
      const until = url.searchParams.get("until");
      const rounds = url.searchParams.get("rounds") === "true";
      const cond = ["site = ?"], args = [site];
      if (since) { cond.push("started_at >= ?"); args.push(since); }
      if (until) { cond.push("started_at <= ?"); args.push(until); }
      const rows = await env.DB.prepare(
        `SELECT id, task, started_at, ok, summary FROM batches WHERE ${cond.join(" AND ")}
         ORDER BY started_at DESC LIMIT 500`
      ).bind(...args).all();
      let out = rows.results ?? [];
      if (rounds && out.length) {
        const ids = out.map(b => b.id);
        const ph = ids.map(() => "?").join(",");
        const rr = await env.DB.prepare(
          `SELECT batch_id, seq, model, in_tok, cached_tok, out_tok, should_cost, actual_cost, ttft_ms
           FROM rounds WHERE batch_id IN (${ph}) ORDER BY batch_id, seq`
        ).bind(...ids).all();
        const byBatch = {};
        for (const r of rr.results ?? []) (byBatch[r.batch_id] ??= []).push(r);
        out = out.map(b => ({ ...b, rounds: byBatch[b.id] ?? [] }));
      }
      return json({ updated: null, version: await dataVersion(env), license: "CC BY 4.0", count: out.length, batches: out });
    }

    if (ep.startsWith("v1/receipts/") && request.method === "GET") {
      const batchId = decodeURIComponent(ep.split("/")[2] || "");
      const b = await env.DB.prepare(`SELECT id, site, task, started_at, ok, summary FROM batches WHERE id = ?`)
        .bind(batchId).first();
      if (!b) return json({ error: "not_found" }, 404);
      const rr = await env.DB.prepare(
        `SELECT seq, model, in_tok, cached_tok, out_tok, should_cost, actual_cost, ttft_ms
         FROM rounds WHERE batch_id = ? ORDER BY seq`
      ).bind(batchId).all();
      return json({ version: await dataVersion(env), license: "CC BY 4.0", receipt: { ...b, rounds: rr.results ?? [] } });
    }

    /* webhooks v1:登记 + 列表(触发在发布脚本里做,Worker 只存) */
    if (ep === "v1/webhooks") {
      if (request.method === "GET") {
        const rows = await env.DB.prepare(`SELECT id, url, topics, created_at FROM webhooks ORDER BY created_at DESC LIMIT 100`).all();
        return json({ version: await dataVersion(env), license: "CC BY 4.0", webhooks: rows.results ?? [] });
      }
      if (request.method === "POST") {
        if (auth.tier !== "pro") return json({ error: "pro_required" }, 403);
        let body; try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
        if (!body?.url || !/^https:\/\//.test(body.url)) return json({ error: "https_url_required" }, 400);
        const id = crypto.randomUUID();
        await env.DB.prepare(`INSERT INTO webhooks(id, url, topics, created_at) VALUES(?,?,?,?)`)
          .bind(id, body.url, JSON.stringify(body.topics ?? ["sites.updated"]), new Date().toISOString()).run();
        return json({ id, note: "数据发布时会 POST 变更摘要到该 URL" }, 201);
      }
    }

    return json({ error: "not_found" }, 404);
  },
};

/* ===== 新站自动接入:API Key 加密(2026-11-10) =====
   明文 key 只在提交请求的内存里出现一次,落库前即 AES-256-GCM 加密;
   密钥 ONBOARD_KEY 只在服务器 api.env 与本机 deploy/onboard.key,绝不进 git/发布目录/聊天。
   密文格式 base64(iv(12) || ciphertext+tag(16)),本机 agent 用 node:crypto 解密。 */
async function encryptOnboardKey(env, plaintext) {
  if (!/^[0-9a-f]{64}$/i.test(String(env.ONBOARD_KEY || ""))) return null;
  const k = await crypto.subtle.importKey("raw", hexToBytes(env.ONBOARD_KEY), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(plaintext));
  const all = new Uint8Array(iv.length + buf.byteLength);
  all.set(iv, 0); all.set(new Uint8Array(buf), iv.length);
  return btoa(String.fromCharCode(...all));
}

/* ===== 管理后台辅助(2026-11-09) =====
   字段白名单:后台只能维护人工声明/展示/探针草稿;sites.json 的评分/价格/延迟等实测字段
   没有写入口,也不允许通过 payload 夹带任意键(否则迟早会变成"后台改数")。 */
const SETTING_FIELDS = {
  profile: ["website", "summary", "tags", "pay_methods", "min_top_up", "recharge_ratio",
    "ratio_cny_per_usd", "source", "verified", "notes", "notice"],
  display: ["featured", "partner", "ad_slot", "hidden", "rank_bias", "badge"],
  probe: ["base_url", "parser", "enabled", "schedule_cron", "directions", "declared_groups", "key_env"],
};
const BOOL_SETTING_FIELDS = new Set(["featured", "partner", "hidden", "enabled"]);
const DEFAULT_REJECT_TEMPLATES = ["内容与实测不符", "含推广/广告信息", "信息不足,请补充证据", "重复提交", "涉及人身攻击或不实指控"];

function sanitizeSettings(raw) {
  const out = {};
  for (const [group, keys] of Object.entries(SETTING_FIELDS)) {
    const src = raw && typeof raw[group] === "object" && raw[group] ? raw[group] : {};
    const g = {};
    for (const k of keys) {
      if (!(k in src)) continue;
      const v = src[k];
      if (BOOL_SETTING_FIELDS.has(k)) g[k] = v === true || v === "true" || v === 1 || v === "on";
      else if (k === "ratio_cny_per_usd") {
        const n = Number(v);
        g[k] = Number.isFinite(n) && n > 0 && n <= 100 ? Math.round(n * 1e6) / 1e6 : null;
      } else if (k === "rank_bias") {
        const n = Number(v);
        g[k] = Number.isFinite(n) ? Math.max(-100, Math.min(100, Math.round(n))) : 0;
      } else g[k] = String(v ?? "").slice(0, 2000);
    }
    out[group] = g;
  }
  return out;
}
function flatSettings(obj) {
  const flat = {};
  for (const [g, fields] of Object.entries(obj || {})) {
    for (const [k, v] of Object.entries(fields || {})) flat[g + "." + k] = v == null ? "" : String(v);
  }
  return flat;
}
async function allSiteSettings(env) {
  const rows = await env.DB.prepare(`SELECT site, payload, updated_at FROM site_settings`).all();
  const settings = {};
  for (const r of rows.results ?? []) {
    try { settings[r.site] = { ...JSON.parse(r.payload), _updated_at: r.updated_at }; } catch {}
  }
  return settings;
}
async function logAction(env, kind, targetType, targetId, detail) {
  await env.DB.prepare(`INSERT INTO admin_actions(id,kind,target_type,target_id,detail,created_at,actor) VALUES(?,?,?,?,?,?,?)`)
    .bind(crypto.randomUUID(), kind, targetType || null, targetId || null,
      JSON.stringify(detail || {}), new Date().toISOString(), "admin").run();
}
async function rejectTemplates(env) {
  const row = await env.DB.prepare(`SELECT v FROM admin_config WHERE k='reject_templates'`).first();
  if (!row) return DEFAULT_REJECT_TEMPLATES;
  try { const a = JSON.parse(row.v); return Array.isArray(a) ? a : DEFAULT_REJECT_TEMPLATES; } catch { return DEFAULT_REJECT_TEMPLATES; }
}
/* 单个裁决逻辑抽出来给批量复用;三张表审核列名不同,统一在这里处理 */
async function applyDecision(env, table, id, approve, reason) {
  const now = new Date().toISOString();
  const status = approve ? (table === "reviews" ? "published" : table === "claims" ? "verified" : "accepted") : "rejected";
  const cols = {
    reviews: { at: "reviewed_at", reason: "reject_reason" },
    submissions: { at: "decided_at", reason: "decision_reason" },
    claims: { at: "verified_at", reason: null },
  }[table];
  if (!cols) return { error: "invalid_type", status: 400 };
  const sets = ["status=?", cols.at + "=?"];
  const args = [status, now];
  if (cols.reason) { sets.push(`${cols.reason}=COALESCE(?,${cols.reason})`); args.push(reason); }
  args.push(id);
  const r = await env.DB.prepare(`UPDATE ${table} SET ${sets.join(", ")} WHERE id=?`).bind(...args).run();
  if (!r.meta.changes) return { error: "not_found", status: 404 };
  return { body: { id, status, reason, note: cols.reason ? null : "claims 表无理由列,本次理由仅回显不落库" } };
}
function probeDraft(settings) {
  const lines = [
    "# RelayLens 探针配置草稿 —— 由管理后台导出(2026-11-09)",
    "# ⚠ 生产服务器没有 probe 管线:本文件须放回本机 relaylens/probe/config/sites.yaml,",
    "#    然后杀掉并重启 schedule,再全量重采(调度器是长驻代码快照,不重启会用旧名单覆盖新数据)。",
    "# ⚠ key_env 只写环境变量名,绝不在此文件里写密钥。",
    "sites:",
  ];
  const q = (s) => JSON.stringify(String(s ?? ""));
  const names = Object.keys(settings).sort();
  let n = 0;
  for (const name of names) {
    const p = settings[name]?.probe || {};
    if (!Object.keys(p).length) continue;
    n++;
    lines.push("  - name: " + q(name));
    if (p.base_url) lines.push("    base_url: " + q(p.base_url));
    if (p.parser) lines.push("    parser: " + q(p.parser));
    lines.push("    enabled: " + (p.enabled === false ? "false" : "true"));
    if (p.key_env) lines.push("    key_env: " + q(p.key_env));
    if (p.schedule_cron) lines.push("    schedule_cron: " + q(p.schedule_cron));
    if (p.directions) lines.push("    directions: [" + String(p.directions).split(/[,，]/).map(s => s.trim()).filter(Boolean).map(q).join(", ") + "]");
    if (p.declared_groups) {
      lines.push("    declared_groups:");
      for (const line of String(p.declared_groups).split("\n")) {
        const [gname, tier, models] = line.split("|").map(s => (s || "").trim());
        if (!gname) continue;
        lines.push("      - { name: " + q(gname) + ", tier: " + q(tier || "primary") + ", models: [" +
          String(models || "").split(/[,，]/).map(s => s.trim()).filter(Boolean).map(q).join(", ") + "] }");
      }
    }
  }
  if (!n) lines.push("  # (尚无站点探针设置)");
  return lines.join("\n") + "\n";
}

async function dataVersion(env) {
  const row = await env.DB.prepare(`SELECT v FROM meta WHERE k='data'`).first();
  try { return JSON.parse(row.v).version ?? null; } catch { return null; }
}

/** 会话:随机 token,库内明文(会话可撤销,与 key 的哈希策略不同层) */
async function newSession(env, uid, provider, display) {
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, "0")).join("");
  const exp = new Date(Date.now() + 30 * 86400e3).toISOString();
  await env.DB.prepare(`INSERT INTO sessions(token, user_id, created_at, expires_at) VALUES(?,?,?,?)`)
    .bind(token, uid, new Date().toISOString(), exp).run();
  return { token, expires_at: exp, user: { id: uid, provider, display } };
}

async function upsertUserAndSession(env, provider, identity, display) {
  let u = await env.DB.prepare(`SELECT id FROM users WHERE provider=? AND identity=?`).bind(provider, identity).first();
  const uid = u?.id ?? crypto.randomUUID();
  if (!u) await env.DB.prepare(`INSERT INTO users(id, provider, identity, display, created_at) VALUES(?,?,?,?,?)`)
    .bind(uid, provider, identity, display, new Date().toISOString()).run();
  else if (display) await env.DB.prepare(`UPDATE users SET display=? WHERE id=?`).bind(display, uid).run();
  return newSession(env, uid, provider, display);
}

/** Bearer 会话解析(过期即无效) */
async function sessionUser(env, request) {
  const m = (request.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.expires_at, u.provider, u.display FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`
  ).bind(m[1].trim()).first();
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) return null;
  return { user_id: row.user_id, provider: row.provider, display: row.display };
}
