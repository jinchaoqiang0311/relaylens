/* 账号服务端到端回归:管理员审核三张表 + 免费端点契约。
 * 纯 node,自带临时 DB 与本地静态数据源,不依赖线上、不写生产数据。
 * 起因(2026-11-05 排查):admin decision 的 SQL 引用了 schema 里不存在的列,
 * submissions/claims 审核 100% 500;/v1/prices 与 /v1/blacklist 读错 sites.json 字段。 */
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

const dataServer = http.createServer((req, res) => {
  if (String(req.url || "").startsWith("/data/sites.json")) {
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(SITES);
  } else { res.writeHead(404); res.end(); }
});

async function main() {
  await new Promise(r => dataServer.listen(0, "127.0.0.1", r));
  const dataPort = dataServer.address().port;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rl-admin-test-"));
  const port = 8900 + Math.floor(Math.random() * 300);
  const ADMIN = "test-admin-token";
  const BASE = `http://127.0.0.1:${port}/relay/api`;
  const env = Object.assign({}, process.env, {
    RL_DB_FILE: path.join(tmp, "api.db"), PORT: String(port), HOST: "127.0.0.1",
    SITE_ORIGIN: `http://127.0.0.1:${dataPort}`, FRONTEND_ORIGIN: "https://example.invalid",
    ADMIN_TOKEN: ADMIN, NODE_OPTIONS: "--no-warnings",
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
  ok(ready, "临时账号服务可启动" + (ready ? "" : " · " + boot.slice(0, 160)));

  const call = async (method, ep, body, headers) => {
    const r = await fetch(BASE + ep, {
      method, headers: Object.assign({ "Content-Type": "application/json" }, headers || {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    let j = null; try { j = await r.json(); } catch {}
    return { status: r.status, j };
  };
  const H = { "X-Admin-Token": ADMIN };

  if (ready) {
    console.log("\n【管理员审核:submissions】");
    const sub = await call("POST", "/submit/onboarding", { site_name: "T", domain: "t.example" });
    ok(sub.status === 201 && !!sub.j.id, "收录申请入队 201 并返回 id");
    if (sub.j && sub.j.id) {
      const d = await call("POST", `/admin/submissions/${sub.j.id}/decision`, { approve: true, reason: "端到端测试" }, H);
      ok(d.status === 200, `审核 submissions 不再 500 (${d.status})`);
      ok(d.j && d.j.status === "accepted", "状态落为 accepted");
      const st = await call("GET", "/submit/status?id=" + sub.j.id);
      ok(st.j && st.j.status === "accepted" && !!st.j.decided_at, "submit/status 读到审核时间与状态");
      ok(st.j && st.j.decision_reason === "端到端测试", "审核理由写入 decision_reason");
    }

    console.log("\n【管理员审核:匿名认领(实际写 submissions.kind=claim)】");
    const clm = await call("POST", "/submit/claim", { site_domain: "https://t.example" });
    ok(clm.status === 201 && !!clm.j.id, "认领申请入队 201 并返回 id");
    if (clm.j && clm.j.id) {
      const d = await call("POST", `/admin/submissions/${clm.j.id}/decision`, { approve: true, reason: "端到端测试" }, H);
      ok(d.status === 200, `匿名认领走 submissions 审核 (${d.status})`);
      const q = await call("GET", "/admin/queue?type=submissions&status=accepted", null, H);
      ok(q.j && q.j.count >= 2, "两条申请都出现在 admin/queue(accepted)");
    }

    console.log("\n【管理员审核:claims 表(登录用户 /claim/apply 产生)】");
    const cid = require("node:crypto").randomUUID();
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(path.join(tmp, "api.db"));
    db.prepare("INSERT INTO claims(id,site,user_id,domain,token,status,created_at) VALUES(?,?,?,?,?,'pending',?)")
      .run(cid, "T", "u1", "t.example", "tok", new Date().toISOString());
    db.close();
    const cd = await call("POST", `/admin/claims/${cid}/decision`, { approve: true, reason: "端到端测试" }, H);
    ok(cd.status === 200, `审核 claims 不再 500 (${cd.status})`);
    const cq = await call("GET", "/admin/queue?type=claims&status=verified", null, H);
    ok(cq.j && cq.j.count >= 1, "claims 审核结果出现在 admin/queue(verified)");

    console.log("\n【免费端点契约】");
    const p = await call("GET", "/v1/prices");
    ok(p.status === 200 && Array.isArray(p.j && p.j.prices), "v1/prices 返回数组而非对象");
    ok(p.j && p.j.count > 0, `v1/prices 有报价行 (${p.j && p.j.count})`);
    const ph = await call("GET", "/v1/prices?honest_only=true");
    ok(ph.status === 200, `v1/prices?honest_only=true 不再 500 (${ph.status})`);
    const b = await call("GET", "/v1/blacklist");
    ok(b.status === 200 && Array.isArray(b.j && b.j.blacklist), "v1/blacklist 返回数组");
    ok(b.j && b.j.note && b.j.note.indexOf("非终局定论") >= 0, "风险名单保留「非终局定论」措辞");

    console.log("\n【安全边界】");
    const reg = await call("POST", "/register", {});
    ok(reg.status === 410, "旧 API Key 注册端点仍返回 410");
    const wrong = await call("POST", "/auth/register", {});
    /* 2026-11-09:注册改两步式,一步式端点是我们主动停用的(410 deprecated),
       但停用判定必须精确匹配 /register,不能连带误伤 auth/* 下的新端点。 */
    ok(wrong.status === 410 && wrong.j && wrong.j.error === "deprecated", "一步式注册按新口径停用 410");
    const step = await call("POST", "/auth/register/start", {});
    ok(step.status !== 410, "两步式发码端点不被 /register 停用规则误命中");
    const big = await call("POST", "/register", { pad: "x".repeat(1_100_000) });
    ok(big.status === 413, "超大请求体被拒(413 payload_too_large)");
  }

  child.kill();
  dataServer.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\napi_admin_decision: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); dataServer.close(); process.exit(1); });
