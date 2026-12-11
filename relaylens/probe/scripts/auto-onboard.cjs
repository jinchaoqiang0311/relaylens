#!/usr/bin/env node
/**
 * auto-onboard.cjs —— 新站自动接入代理(2026-11-10)
 *
 * 后台填「中转站网址 / Base URL / API Key」→ 服务器加密排队 → 本代理:
 *   领取密文 → 解密 → 自动探测 parser → 追加 sites.yaml + secrets/sites.env
 *   → 跑 health/price 免费探针(绝不跑 billing)→ cli sync → build-relay.js → 发布
 *   → 回报状态。自此站点出现在榜单(无数据也按诚实空值展现,不编数)。
 *
 * 为什么必须跑在本机:生产服务器没有 probe 管线,探针/调度器都在本机。
 * ⚠ 铁律:若本机有常驻 `tsx cli.ts schedule`,它是代码快照,改 sites.yaml 后必须
 *   杀掉重启再全量重采;本代理检测到就拒绝执行并标记 failed,不擅自 kill 进程。
 *
 * 用法:
 *   node relaylens/probe/scripts/auto-onboard.cjs --dry-run   # 只探测,不写文件不发布
 *   node ... --once        # 处理一轮 pending 后退出
 *   node ... --watch       # 常驻轮询(默认 20s)
 * 环境变量覆盖:RL_ONBOARD_API / RL_ONBOARD_TOKEN_FILE / RL_ONBOARD_KEY_FILE /
 *              RL_ONBOARD_DEPLOY_TO / RL_ONBOARD_INTERVAL
 *
 * 安全:明文 key 只在内存里出现,不落日志、不进 git、不进发布目录、不回显。
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const PROBE = path.resolve(__dirname, "..");
const WORKSPACE = path.resolve(PROBE, "..", "..");
const SITES_YAML = path.join(PROBE, "config", "sites.yaml");
const SECRETS = path.join(PROBE, "config", "secrets", "sites.env");
const API_BASE = process.env.RL_ONBOARD_API || "https://aipaihangbang.cn/relay/api";
const TOKEN_FILE = process.env.RL_ONBOARD_TOKEN_FILE || path.join(WORKSPACE, "deploy", "admin-token.local.txt");
const KEY_FILE = process.env.RL_ONBOARD_KEY_FILE || path.join(WORKSPACE, "deploy", "onboard.key");
const DEPLOY_TO = process.env.RL_ONBOARD_DEPLOY_TO || "ssh:root@47.102.222.19:/www/wwwroot/aipaihangbang_cn/relay";
const DEPLOY_KEY = path.join(WORKSPACE, "deploy", "aliyun_key");
const INTERVAL = Number(process.env.RL_ONBOARD_INTERVAL || 20) * 1000;

/* ---------- 凭据读取(任何报错都不回显值) ---------- */
function readToken() {
  const lines = fs.readFileSync(TOKEN_FILE, "utf8").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const t = lines[lines.length - 1] || "";
  if (!/^[0-9a-f]{32,128}$/i.test(t)) throw new Error("ADMIN_TOKEN 文件格式异常(检查 deploy/admin-token.local.txt)");
  return t;
}
function readKey() {
  const k = fs.readFileSync(KEY_FILE, "utf8").trim();
  if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error("ONBOARD_KEY 格式异常(检查 deploy/onboard.key)");
  return Buffer.from(k, "hex");
}
/* AES-256-GCM:worker 侧密文 = base64(iv(12) || ciphertext || tag(16)) */
function decryptKey(keyEnc, keyBuf) {
  const all = Buffer.from(keyEnc, "base64");
  if (all.length < 29) throw new Error("密文长度异常");
  const iv = all.subarray(0, 12), tag = all.subarray(all.length - 16), ct = all.subarray(12, all.length - 16);
  const d = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
}

/* ---------- 纯函数(导出供测试,不触碰文件) ---------- */
function deriveSiteName(baseUrl) {
  let host;
  try { host = new URL(baseUrl).hostname.toLowerCase(); } catch { return ""; }
  const parts = host.split(".").filter(Boolean);
  const skip = new Set(["www", "api", "openai", "gateway", "v1", "app", "dash", "console", "com", "net", "cn", "io", "top", "dev", "me", "space", "cc", "site", "ai"]);
  let label = parts.find(p => !skip.has(p)) || parts[0] || "";
  let name = label.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!name || name.length < 2) name = (parts.find(p => !skip.has(p) && p.length > 2) || parts[0] || "").replace(/[^a-z0-9]+/g, "-");
  return name.slice(0, 32);
}
function keyEnvName(siteName) {
  return "RL_" + siteName.toUpperCase().replace(/[^A-Z0-9]/g, "_") + "_API_KEY";
}
function buildYamlBlock(e) {
  const q = s => JSON.stringify(String(s ?? ""));
  return `  # ---- 自动接入(后台三字段提交,${new Date().toISOString().slice(0, 10)}) ----
  - name: ${q(e.siteName)}
    base_url: ${q(e.baseUrl)}
    enabled: true
    tags: ["relay", "auto-onboard"]
    parser: ${q(e.parser)}
    key_env: ${q(e.keyEnv)}
    directions: ["text"]
    notes: ${q("自动接入 · 官网 " + e.website + " · 价格/健康以首轮实测为准")}
`;
}
/** 自动识别定价形态:new-api 系公开 /api/pricing;否则看 /models 是否为 OpenAI 兼容。
    识别不了就标 pending(getParser 返回 null → 价格空集),绝不猜价格。 */
async function detectParser(baseUrl, apiKey) {
  let origin;
  try { origin = new URL(baseUrl).origin; } catch { return "pending"; }
  const headers = { "User-Agent": "RelayLens-Probe/0.1", Authorization: "Bearer " + apiKey };
  try {
    const r = await fetch(origin + "/api/pricing", { headers, signal: AbortSignal.timeout(12000) });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (j && (Array.isArray(j.data) || j.success === true)) return "newapi";
    }
  } catch { /* 探测失败不算错误 */ }
  try {
    const r = await fetch(String(baseUrl).replace(/\/+$/, "") + "/models", { headers, signal: AbortSignal.timeout(12000) });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (j && (Array.isArray(j.data) || Array.isArray(j.models))) return "newapi";
    }
  } catch { /* 探测失败不算错误 */ }
  return "pending";
}
function sanitizeError(e) {
  return String((e && e.message) || e).slice(0, 400).replace(/Bearer\s+\S+/gi, "Bearer ***");
}

/* ---------- 服务器通信 ---------- */
async function api(method, ep, body, token) {
  const r = await fetch(API_BASE + ep, {
    method,
    headers: { "X-Admin-Token": token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${ep} HTTP ${r.status}: ${j.error || ""}`);
  return j;
}

/* ---------- 本机执行 ---------- */
function run(cmd, args, cwd, timeoutMs) {
  const r = spawnSync(cmd, args, {
    cwd, encoding: "utf8", shell: process.platform === "win32",
    windowsHide: true, timeout: timeoutMs || 15 * 60 * 1000, maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0] || ""} 失败(${r.status}): ${sanitizeError((r.stderr || r.stdout || "").slice(-400))}`);
  return r.stdout || "";
}
function schedulerRunning() {
  if (process.platform !== "win32") return false;
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'cli\\.ts.*schedule' } | Select-Object -First 1 -ExpandProperty ProcessId"],
  { encoding: "utf8", windowsHide: true, timeout: 20000 });
  return /\d{2,}/.test(r.stdout || "");
}
function appendEntry(e, apiKey) {
  const beforeYaml = fs.readFileSync(SITES_YAML, "utf8");
  const beforeSecrets = fs.existsSync(SECRETS) ? fs.readFileSync(SECRETS, "utf8") : "";
  if (new RegExp(`name:\\s*["']${e.siteName}["']`).test(beforeYaml)) throw new Error("sites.yaml 已存在同名站点:" + e.siteName);
  if (beforeYaml.includes(e.baseUrl)) throw new Error("sites.yaml 已存在同一 base_url");
  if (beforeSecrets.includes(e.keyEnv + "=")) throw new Error("secrets 已存在同名变量:" + e.keyEnv);
  fs.appendFileSync(SITES_YAML, "\n" + buildYamlBlock(e), "utf8");
  fs.appendFileSync(SECRETS, (beforeSecrets.endsWith("\n") ? "" : "\n") + e.keyEnv + "=" + apiKey + "\n", "utf8");
  return { beforeYaml, beforeSecrets };
}
function rollback(before) {
  try { fs.writeFileSync(SITES_YAML, before.beforeYaml, "utf8"); } catch (e) { console.error("回滚 sites.yaml 失败:", sanitizeError(e)); }
  try { fs.writeFileSync(SECRETS, before.beforeSecrets, "utf8"); } catch (e) { console.error("回滚 secrets 失败:", sanitizeError(e)); }
}

async function processOne(item, opts, token, keyBuf) {
  const apiKey = decryptKey(item.key_enc, keyBuf);
  const siteName = deriveSiteName(item.base_url);
  if (!siteName) throw new Error("无法从 base_url 推导站点名");
  const parser = await detectParser(item.base_url, apiKey);
  const e = { siteName, website: item.website, baseUrl: item.base_url, parser, keyEnv: keyEnvName(siteName) };
  if (opts.dryRun) {
    console.log("DRY-RUN " + JSON.stringify({ id: item.id, siteName, parser, keyEnv: e.keyEnv, wouldDeploy: true }));
    return;
  }
  let before = null;
  try {
    if (schedulerRunning()) throw new Error("检测到常驻 schedule:请先杀掉重启并全量重采,否则旧代码会覆盖新名单(铁律 11)");
    before = appendEntry(e, apiKey);
    /* 只跑免费任务;billing 会真实扣费,绝不在自动流程里触发 */
    run("npx", ["tsx", "cli.ts", "once", "--task=health", "--site=" + siteName], PROBE);
    run("npx", ["tsx", "cli.ts", "once", "--task=price", "--site=" + siteName], PROBE);
    run("npx", ["tsx", "cli.ts", "sync"], PROBE);
    run("node", ["build-relay.js"], WORKSPACE);
    run("node", ["deploy/deploy.mjs", "--skip-build", "--to=" + DEPLOY_TO, "--key=" + DEPLOY_KEY], WORKSPACE);
    await api("POST", `/admin/onboard/site/${item.id}/status`, { status: "applied", site_name: siteName, parser }, token);
    console.log("APPLIED " + item.id + " → " + siteName + " (parser=" + parser + ") 已采集并发布");
  } catch (err) {
    if (before) rollback(before);
    await api("POST", `/admin/onboard/site/${item.id}/status`, { status: "failed", site_name: siteName, parser, error: sanitizeError(err) }, token);
    console.error("FAILED " + item.id + " → " + sanitizeError(err));
  }
}

async function pollOnce(opts, token, keyBuf) {
  const list = await api("GET", "/admin/onboard/site?status=pending", null, token);
  for (const item of list.items || []) {
    const claim = await api("GET", `/admin/onboard/site/${item.id}/key`, null, token);
    if (!claim.key_enc) continue;
    await processOne({ id: item.id, website: claim.website, base_url: claim.base_url, key_enc: claim.key_enc }, opts, token, keyBuf);
  }
  return (list.items || []).length;
}

async function main() {
  const opts = { dryRun: process.argv.includes("--dry-run"), once: process.argv.includes("--once"), watch: process.argv.includes("--watch") };
  const token = readToken(), keyBuf = readKey();
  if (!opts.once && !opts.watch && !opts.dryRun) opts.once = true;
  console.log("[auto-onboard] " + (opts.dryRun ? "dry-run" : opts.watch ? "watch" : "once") + " · " + API_BASE);
  do {
    try {
      const n = await pollOnce(opts, token, keyBuf);
      if (n) console.log("[auto-onboard] 本轮处理 " + n + " 条");
    } catch (e) { console.error("[auto-onboard] " + sanitizeError(e)); }
    if (opts.watch) await new Promise(r => setTimeout(r, INTERVAL));
  } while (opts.watch);
}

module.exports = { deriveSiteName, keyEnvName, buildYamlBlock, decryptKey, detectParser, sanitizeError };
if (require.main === module) main().catch(e => { console.error("[auto-onboard] " + sanitizeError(e)); process.exit(1); });
