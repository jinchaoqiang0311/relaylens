/* 两步式邮箱+密码注册端到端回归(2026-11-09)。
 * 纯 node,自带临时 DB、本地静态数据源与本地模拟发信端点,不依赖线上、不写生产数据。
 * 锁死:一步式注册已停用、注册必须先验邮箱所有权、注册码与登录码不串用、
 *       发码不建号、码一次性消费、PBKDF2 哈希落库(明文绝不入库)、重复邮箱、
 *       弱密码、错误密码、统一错误码、会话可用、旧 /register 仍 410。 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const SRV = path.join(ROOT, "api-worker", "node", "server.mjs");
const SITES = fs.readFileSync(path.join(ROOT, "relaylens-home", "data", "sites.json"));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let hasSqlite = true;
try { require("node:sqlite"); } catch { hasSqlite = false; }
if (!hasSqlite) { console.log("SKIP: 当前 Node 无 node:sqlite(需 ≥22)"); process.exit(0); }

const mailBodies = [];
const dataServer = http.createServer((req, res) => {
  const u = String(req.url || "");
  if (u.startsWith("/data/sites.json")) {
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(SITES);
  } else if (u.startsWith("/emails")) {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      mailBodies.push(body);
      res.writeHead(200, { "Content-Type": "application/json" }); res.end('{"id":"mock"}');
    });
  } else { res.writeHead(404); res.end(); }
});

async function main() {
  await new Promise(r => dataServer.listen(0, "127.0.0.1", r));
  const dataPort = dataServer.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rl-pw-test-"));
  const dbFile = path.join(tmp, "api.db");
  const port = 9200 + Math.floor(Math.random() * 300);
  const BASE = `http://127.0.0.1:${port}/relay/api`;
  const env = Object.assign({}, process.env, {
    RL_DB_FILE: dbFile, PORT: String(port), HOST: "127.0.0.1",
    SITE_ORIGIN: `http://127.0.0.1:${dataPort}`, FRONTEND_ORIGIN: "https://example.invalid",
    ADMIN_TOKEN: "test-admin-token", NODE_OPTIONS: "--no-warnings",
    RESEND_API_KEY: "test-key", RESEND_API_URL: `http://127.0.0.1:${dataPort}/emails`,
    GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "",
  });
  const child = spawn(process.execPath, [SRV], { env, stdio: ["ignore", "pipe", "pipe"] });
  let boot = "";
  child.stdout.on("data", d => boot += d.toString());
  child.stderr.on("data", d => boot += "[err] " + d.toString());
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/auth/config")).ok) { ready = true; break; } } catch {}
    await sleep(200);
  }
  ok(ready, "临时账号服务可启动" + (ready ? "" : " · " + boot.slice(0, 200)));
  const call = async (method, ep, body) => {
    const r = await fetch(BASE + ep, {
      method, headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    let j = null; try { j = await r.json(); } catch {}
    return { status: r.status, j };
  };
  if (!ready) { child.kill(); dataServer.close(); return; }
  const { DatabaseSync } = require("node:sqlite");
  const readDb = (fn) => {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try { return fn(db); } finally { db.close(); }
  };
  const regCodeFor = (email) => readDb(db => {
    const r = db.prepare("SELECT code, attempts FROM register_codes WHERE email=?").get(email);
    return r || null;
  });

  console.log("\n【能力探测与旧端点】");
  const cfg = await call("GET", "/auth/config");
  ok(cfg.j && cfg.j.password === true && cfg.j.register === true, "auth/config 声明密码登录与注册通道可用");
  const oldReg = await call("POST", "/register", {});
  ok(oldReg.status === 410, "旧 POST /register(发 API Key)仍 410");
  const oneStep = await call("POST", "/auth/register", { email: "Test@Example.com", password: "s3cret-pass" });
  ok(oneStep.status === 410 && oneStep.j.error === "deprecated", "一步式注册已停用 410(不再直接建号)");

  console.log("\n【注册资料校验 / 没有验证码不能建号】");
  const badMail = await call("POST", "/auth/register/start", { email: "not-an-email", password: "abc12345" });
  ok(badMail.status === 400 && badMail.j.error === "invalid_email", "发码时非法邮箱 400");
  const weakStart = await call("POST", "/auth/register/start", { email: "a@b.com", password: "123" });
  ok(weakStart.status === 400 && weakStart.j.error === "weak_password", "发码时弱密码 400");
  const noCode = await call("POST", "/auth/register/verify", { email: "Test@Example.com", password: "s3cret-pass", code: "123456" });
  ok(noCode.status === 400 && noCode.j.error === "code_not_found", "没发过验证码就无法建号");
  ok(readDb(db => db.prepare("SELECT COUNT(*) n FROM credentials").get().n) === 0, "credentials 表仍为空");

  console.log("\n【第一步:发注册验证码,但不建号】");
  const start = await call("POST", "/auth/register/start", { email: "Test@Example.com", password: "s3cret-pass" });
  ok(start.status === 200 && start.j.sent === true, "注册验证码发送成功");
  const rc = regCodeFor("test@example.com");
  ok(!!rc && /^\d{6}$/.test(rc.code), "register_codes 存了 6 位数字验证码");
  ok(mailBodies.length === 1 && mailBodies[0].includes("注册验证码"), "邮件主题标明是注册验证码");
  ok(readDb(db => db.prepare("SELECT COUNT(*) n FROM credentials").get().n) === 0, "发码阶段绝不建账号");
  ok(readDb(db => db.prepare("SELECT COUNT(*) n FROM users").get().n) === 0, "发码阶段绝不写 users");

  console.log("\n【错码计数 / 注册码与登录码不串用】");
  const wrongCode = await call("POST", "/auth/register/verify", {
    email: "Test@Example.com", password: "s3cret-pass", code: rc.code === "000000" ? "111111" : "000000",
  });
  ok(wrongCode.status === 400 && wrongCode.j.error === "code_mismatch", "错验证码 400");
  ok(regCodeFor("test@example.com").attempts === 1, "错码原子递增 attempts");
  const mailStart = await call("POST", "/auth/email/start", { email: "login@example.com" });
  ok(mailStart.status === 200, "登录验证码仍可独立发送");
  const loginCode = readDb(db => db.prepare("SELECT code FROM email_codes WHERE email=?").get("login@example.com").code);
  const crossReg = await call("POST", "/auth/register/verify", {
    email: "login@example.com", password: "s3cret-pass", code: loginCode,
  });
  ok(crossReg.status === 400 && crossReg.j.error === "code_not_found", "登录验证码不能拿来注册(两码分表)");

  console.log("\n【字段校验前置不吞验证码】");
  const start2 = await call("POST", "/auth/register/start", { email: "second@example.com", password: "s3cret-pass" });
  ok(start2.status === 200, "第二个邮箱发码成功");
  const rc2 = regCodeFor("second@example.com");
  const crossLogin = await call("POST", "/auth/email/verify", { email: "second@example.com", code: rc2.code });
  ok(crossLogin.status === 400 && crossLogin.j.error === "code_not_found", "注册验证码不能拿来登录");
  const weakVerify = await call("POST", "/auth/register/verify", {
    email: "second@example.com", password: "123", code: rc2.code,
  });
  ok(weakVerify.status === 400 && weakVerify.j.error === "weak_password", "验码阶段弱密码 400");
  ok(!!regCodeFor("second@example.com"), "字段填错不消耗验证码,用户无需重新收信");

  console.log("\n【第二步:验码通过才建号】");
  const verify = await call("POST", "/auth/register/verify", {
    email: "Test@Example.com", password: "s3cret-pass", display: "小明", code: rc.code,
  });
  ok(verify.status === 201 && !!verify.j.token, "验证码正确后注册 201 并返回会话 token");
  ok(verify.j.user && verify.j.user.display === "小明", "昵称写入 user.display");
  ok(new Date(verify.j.expires_at) > new Date(), "会话有 30 天有效期");
  ok(!regCodeFor("test@example.com"), "验证码一次性消费,重放同码必然失效");

  console.log("\n【凭据落库检查】");
  const row = readDb(db => db.prepare("SELECT * FROM credentials WHERE email=?").get("test@example.com"));
  ok(!!row && !!row.salt && !!row.password_hash, "credentials 表存了盐与哈希");
  ok(!!row && row.salt.length === 32, "每账号 16 字节随机盐");
  ok(!!row && row.password_hash.length === 64, "PBKDF2-SHA256 派生 32 字节");
  ok(!!row && !JSON.stringify(row).includes("s3cret-pass"), "明文密码绝不落库");
  ok(!!row && row.password_hash !== "s3cret-pass", "哈希不等于明文");

  console.log("\n【重复注册与登录】");
  const dupStart = await call("POST", "/auth/register/start", { email: "test@example.com", password: "s3cret-pass" });
  ok(dupStart.status === 409 && dupStart.j.error === "email_taken", "已注册邮箱再发码 409");
  const wrong = await call("POST", "/auth/login", { email: "test@example.com", password: "wrong-pass" });
  ok(wrong.status === 401 && wrong.j.error === "invalid_credentials", "错误密码 401");
  const nobody = await call("POST", "/auth/login", { email: "nobody@example.com", password: "whatever1" });
  ok(nobody.status === 401 && nobody.j.error === "invalid_credentials", "不存在的邮箱同一错误码(防枚举)");
  const login = await call("POST", "/auth/login", { email: "TEST@example.com", password: "s3cret-pass" });
  ok(login.status === 200 && !!login.j.token, "大小写归一化后密码登录成功");

  console.log("\n【会话可用】");
  const me = await fetch(BASE + "/auth/me", { headers: { Authorization: "Bearer " + login.j.token } });
  const meJson = await me.json();
  /* /auth/me 直接返回 sessionUser 对象 {user_id, provider, display},没有 user 包装 */
  ok(me.status === 200 && !!meJson.user_id, "新会话可访问 /auth/me");
  ok(meJson.display === "小明", "会话里带回昵称");

  console.log("\n【限流】");
  let limited = false;
  for (let i = 0; i < 12; i++) {
    const r = await call("POST", "/auth/login", { email: "brute@example.com", password: "guess" + i });
    if (r.status === 429) { limited = true; break; }
  }
  ok(limited, "同一邮箱连续错误登录触发限流 429");

  child.kill();
  dataServer.close();
  /* Windows 上子进程可能仍握着 sqlite 文件句柄,rmSync 会 EPERM;
     清理失败不影响断言结论,临时目录交给系统回收。 */
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

main().then(() => {
  console.log("\npassword_auth: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}).catch(e => { console.error(e); process.exit(1); });
