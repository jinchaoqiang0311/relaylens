/* 新站自动接入队列端到端回归(2026-11-10)。
 * 纯 node,自带临时 DB,不依赖线上、不写生产数据、不碰真实密钥。
 * 锁死:三字段校验、API Key 落库前 AES-256-GCM 加密(明文绝不落库)、
 *       列表不下发密文、重复 base_url、领取/状态回报/删除、无令牌 403。 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const SRV = path.join(ROOT, "api-worker", "node", "server.mjs");
const SITES = fs.readFileSync(path.join(ROOT, "relaylens-home", "data", "sites.json"));
const TOKEN = "test-admin-token";
const ONBOARD_KEY = "a1b2c3d4".repeat(8);   // 64 hex = 32 bytes,仅测试用
const PLAIN_KEY = "sk-test-key-12345678";
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let hasSqlite = true;
try { require("node:sqlite"); } catch { hasSqlite = false; }
if (!hasSqlite) { console.log("SKIP: 当前 Node 无 node:sqlite(需 ≥22)"); process.exit(0); }

const dataServer = http.createServer((req, res) => {
  if (String(req.url || "").startsWith("/data/sites.json")) {
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(SITES);
  } else { res.writeHead(404); res.end(); }
});

async function main() {
  await new Promise(r => dataServer.listen(0, "127.0.0.1", r));
  const dataPort = dataServer.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rl-onboard-test-"));
  const dbFile = path.join(tmp, "api.db");
  const port = 9800 + Math.floor(Math.random() * 150);
  const BASE = `http://127.0.0.1:${port}/relay/api`;
  const env = Object.assign({}, process.env, {
    RL_DB_FILE: dbFile, PORT: String(port), HOST: "127.0.0.1",
    SITE_ORIGIN: `http://127.0.0.1:${dataPort}`, FRONTEND_ORIGIN: "https://example.invalid",
    ADMIN_TOKEN: TOKEN, ONBOARD_KEY, NODE_OPTIONS: "--no-warnings",
    RESEND_API_KEY: "", GITHUB_CLIENT_ID: "", GITHUB_CLIENT_SECRET: "",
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
  const call = async (method, ep, body, admin = true) => {
    const r = await fetch(BASE + ep, {
      method,
      headers: Object.assign({ "Content-Type": "application/json" }, admin ? { "X-Admin-Token": TOKEN } : {}),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let j = null; try { j = await r.json(); } catch {}
    return { status: r.status, j };
  };
  if (!ready) { child.kill(); dataServer.close(); return; }
  const { DatabaseSync } = require("node:sqlite");

  console.log("\n【鉴权与三字段校验】");
  const body = { website: "https://foo.com", base_url: "https://api.foo.com/v1", api_key: PLAIN_KEY };
  const noTok = await call("POST", "/admin/onboard/site", body, false);
  ok(noTok.status === 403, "无令牌提交 403");
  for (const [field, value, err] of [
    ["website", "http://foo.com", "invalid_website"],
    ["base_url", "not-a-url", "invalid_base_url"],
    ["api_key", "short", "invalid_api_key"],
  ]) {
    const r = await call("POST", "/admin/onboard/site", Object.assign({}, body, { [field]: value }));
    ok(r.status === 400 && r.j.error === err, field + " 非法被拒(" + err + ")");
  }

  console.log("\n【提交与加密落库】");
  const add = await call("POST", "/admin/onboard/site", body);
  if (add.status !== 201) console.log("  DEBUG submit:", add.status, JSON.stringify(add.j), "boot:", boot.slice(-300));
  ok(add.status === 201 && add.j.ok && /^OB-/.test(add.j.id), "三字段提交成功并返回队列 id");
  const id = add.j.id;
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const row = db.prepare("SELECT * FROM onboard_sites WHERE id=?").get(id);
  db.close();
  ok(!!row && row.status === "pending", "队列初始状态 pending");
  ok(!!row && !JSON.stringify(row).includes(PLAIN_KEY), "明文 API Key 绝不落库");
  ok(!!row && !/^sk-/.test(row.key_enc), "库中只有密文");
  const all = Buffer.from(row.key_enc, "base64");
  const dec = crypto.createDecipheriv("aes-256-gcm", Buffer.from(ONBOARD_KEY, "hex"), all.subarray(0, 12));
  dec.setAuthTag(all.subarray(all.length - 16));
  const plain = Buffer.concat([dec.update(all.subarray(12, all.length - 16)), dec.final()]).toString("utf8");
  ok(plain === PLAIN_KEY, "密文可被本机同密钥解密回原文(AES-256-GCM 往返)");

  console.log("\n【列表 / 重复 / 领取 / 状态 / 删除】");
  const list = await call("GET", "/admin/onboard/site");
  ok(list.status === 200 && list.j.count === 1, "队列列表可读");
  ok(list.j.items[0] && !("key_enc" in list.j.items[0]), "列表不下发密文");
  const dup = await call("POST", "/admin/onboard/site", body);
  ok(dup.status === 409 && dup.j.error === "already_queued", "重复 base_url 被拒");
  const claim = await call("GET", `/admin/onboard/site/${id}/key`);
  ok(claim.status === 200 && claim.j.key_enc === row.key_enc, "agent 可领取密文");
  const afterClaim = await call("GET", "/admin/onboard/site?status=claimed");
  ok(afterClaim.j.count === 1, "领取后状态变 claimed(不会重复处理)");
  const badStatus = await call("POST", `/admin/onboard/site/${id}/status`, { status: "nope" });
  ok(badStatus.status === 400 && badStatus.j.error === "invalid_status", "非法状态被拒");
  const done = await call("POST", `/admin/onboard/site/${id}/status`, { status: "applied", site_name: "foo", parser: "newapi" });
  ok(done.status === 200 && done.j.status === "applied", "agent 回报接入成功");
  const applied = await call("GET", "/admin/onboard/site?status=applied");
  ok(applied.j.count === 1 && applied.j.items[0].site_name === "foo" && applied.j.items[0].parser === "newapi", "状态/站点名/解析器可读回");
  const del = await call("DELETE", `/admin/onboard/site/${id}`);
  ok(del.status === 200 && del.j.deleted === true, "管理员可删除记录");
  const empty = await call("GET", "/admin/onboard/site");
  ok(empty.j.count === 0, "删除后队列为空");

  child.kill();
  dataServer.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

main().then(() => {
  console.log("\nonboard_site: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}).catch(e => { console.error(e); process.exit(1); });
