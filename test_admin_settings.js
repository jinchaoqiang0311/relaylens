/* 管理后台扩展端到端回归(2026-11-09)。
 * 纯 node,自带临时 DB 与本地静态数据源,不依赖线上、不写生产数据。
 * 锁死:令牌鉴权、字段白名单(实测字段夹带不进库)、逐字段变更日志、
 *       待办统计、驳回模板、批量裁决、审核历史、探针 YAML 草稿不含密钥。 */
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");

const ROOT = __dirname;
const SRV = path.join(ROOT, "api-worker", "node", "server.mjs");
const SITES = fs.readFileSync(path.join(ROOT, "relaylens-home", "data", "sites.json"));
const TOKEN = "test-admin-token";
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
  const dbFile = path.join(tmp, "api.db");
  const port = 9500 + Math.floor(Math.random() * 300);
  const BASE = `http://127.0.0.1:${port}/relay/api`;
  const env = Object.assign({}, process.env, {
    RL_DB_FILE: dbFile, PORT: String(port), HOST: "127.0.0.1",
    SITE_ORIGIN: `http://127.0.0.1:${dataPort}`, FRONTEND_ORIGIN: "https://example.invalid",
    ADMIN_TOKEN: TOKEN, NODE_OPTIONS: "--no-warnings",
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

  console.log("\n【鉴权与待办统计】");
  const noTok = await call("GET", "/admin/stats", undefined, false);
  ok(noTok.status === 403 && noTok.j.error === "admin_only", "无令牌访问后台端点 403");
  const stats = await call("GET", "/admin/stats");
  ok(stats.status === 200 && stats.j.pending && stats.j.pending.reviews === 0, "待办统计返回三队列计数");

  console.log("\n【站点设置:白名单与变更日志】");
  const payload1 = {
    profile: { website: "https://aixoras.com", summary: "中转站", min_top_up: "¥5",
      ratio_cny_per_usd: 1, source: "manual", verified: "2026-10-17",
      score: 999, evil: "should-not-persist" },
    display: { featured: true, partner: false, hidden: false, badge: "编辑推荐", rank_bias: 3, ad_slot: "" },
    probe: { base_url: "https://aixoras.com", parser: "newapi", enabled: true,
      schedule_cron: "*/30 * * * *", directions: "text, image",
      declared_groups: "特价Claude|special|claude-opus-4-6,claude-sonnet-5", key_env: "AIXORAS_API_KEY" },
  };
  const save1 = await call("PUT", "/admin/site-settings", { site: "aixoras", payload: payload1 });
  ok(save1.status === 200 && save1.j.ok === true, "保存站点设置成功");
  ok(save1.j.changed > 10, "首次保存逐字段记录变更(changed=" + save1.j.changed + ")");
  const pub = await call("GET", "/v1/site-settings", undefined, false);
  ok(pub.status === 200 && pub.j.settings.aixoras.profile.website === "https://aixoras.com", "公开只读端点可读运营设置");
  const stored = pub.j.settings.aixoras;
  ok(!("score" in stored.profile) && !("evil" in stored.profile), "实测字段与夹带字段被白名单丢弃");
  ok(stored.display.featured === true && stored.display.rank_bias === 3, "布尔与数值字段按类型归一");
  ok(stored.probe.enabled === true, "探针草稿字段落库");
  const hist1 = await call("GET", "/admin/site-settings/history?site=aixoras");
  ok(hist1.status === 200 && hist1.j.items.length === save1.j.changed, "变更日志条数与本次变更字段数一致");
  const websiteChange = hist1.j.items.find(x => x.field === "profile.website");
  ok(!!websiteChange && websiteChange.new_value === "https://aixoras.com" && !websiteChange.old_value, "变更日志记下改前/改后");
  const same = await call("PUT", "/admin/site-settings", { site: "aixoras", payload: stored });
  ok(same.status === 200 && same.j.changed === 0, "重复保存相同内容不产生新变更");
  const payload2 = JSON.parse(JSON.stringify(stored));
  payload2.profile.min_top_up = "¥10";
  const save2 = await call("PUT", "/admin/site-settings", { site: "aixoras", payload: payload2 });
  ok(save2.status === 200 && save2.j.changed === 1, "只改一个字段时只记一条变更");
  const badSite = await call("PUT", "/admin/site-settings", { site: "bad/../site", payload: {} });
  ok(badSite.status === 400 && badSite.j.error === "invalid_site", "站点名非法字符被拒");

  console.log("\n【模板 / 批量裁决 / 审核历史】");
  const tpl0 = await call("GET", "/admin/config/reject-templates");
  ok(tpl0.status === 200 && tpl0.j.templates.length >= 3, "驳回理由模板有默认值");
  const tplPut = await call("PUT", "/admin/config/reject-templates", { templates: ["证据不足", "含广告"] });
  ok(tplPut.status === 200 && tplPut.j.templates.length === 2, "模板可编辑");
  const tpl1 = await call("GET", "/admin/config/reject-templates");
  ok(tpl1.j.templates[0] === "证据不足", "模板编辑后可读回");

  const ids = ["rev-a", "rev-b"];
  const w = new DatabaseSync(dbFile);
  ids.forEach((id, i) => w.prepare(
    "INSERT INTO reviews(id,site,user_id,stars,text,status,created_at) VALUES(?,?,?,?,?,'pending',?)"
  ).run(id, "aixoras", "u" + i, 5, "这是一条用于回归测试的用户评论内容", new Date().toISOString()));
  w.close();
  const stats2 = await call("GET", "/admin/stats");
  ok(stats2.j.pending.reviews === 2, "待办统计随队列变化");
  const batch = await call("POST", "/admin/batch-decision", { type: "reviews", ids, approve: true });
  ok(batch.status === 200 && batch.j.done.length === 2 && batch.j.failed.length === 0, "批量通过两条评论");
  const stats3 = await call("GET", "/admin/stats");
  ok(stats3.j.pending.reviews === 0, "批量裁决后待办归零");
  const single = await call("POST", "/admin/reviews/rev-a/decision", { approve: false, reason: "证据不足" });
  ok(single.status === 200 && single.j.status === "rejected", "单条裁决仍可用(复用同一逻辑)");
  const badBatch = await call("POST", "/admin/batch-decision", { type: "unknown", ids: ["x"], approve: true });
  ok(badBatch.status === 400 && badBatch.j.error === "invalid_batch", "非法批量类型被拒");
  const audit = await call("GET", "/admin/audit-log");
  const kinds = audit.j.items.map(x => x.kind);
  ok(audit.status === 200 && kinds.includes("settings_save") && kinds.includes("batch_decision") && kinds.includes("decision"),
    "审核历史覆盖设置保存/批量/单条裁决");

  console.log("\n【探针草稿导出】");
  const draftResp = await fetch(BASE + "/admin/probe-draft", { headers: { "X-Admin-Token": TOKEN } });
  const draft = await draftResp.text();
  ok(draftResp.status === 200 && draft.includes('name: "aixoras"') && draft.includes('base_url: "https://aixoras.com"'), "YAML 草稿含站点与 base_url");
  ok(draft.includes('key_env: "AIXORAS_API_KEY"') && !draft.includes("sk-"), "草稿只写环境变量名,不含任何密钥");
  ok(draft.includes("重启 schedule"), "草稿明确提示需重启调度器并全量重采");
  ok(draft.includes("claude-opus-4-6"), "分组声明按行解析进 YAML");

  child.kill();
  dataServer.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

main().then(() => {
  console.log("\nadmin_settings: " + pass + " passed, " + fail + " failed");
  process.exit(fail ? 1 : 0);
}).catch(e => { console.error(e); process.exit(1); });
