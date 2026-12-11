/* 本机 auto-onboard 代理纯函数回归(2026-11-10)。
 * 只 require 模块调用导出函数,不启动 main、不写任何配置文件、不联网、不发布。 */
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const agent = require("./relaylens/probe/scripts/auto-onboard.cjs");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m); } };

console.log("\n【站点名与环境变量名推导】");
ok(agent.deriveSiteName("https://api.foo.com/v1") === "foo", "api.foo.com → foo");
ok(agent.deriveSiteName("https://www.bar.cn") === "bar", "www.bar.cn → bar");
ok(agent.deriveSiteName("https://ai-jump.cc/v1") === "ai-jump", "含连字符的域名保持可读");
ok(agent.deriveSiteName("not-a-url") === "", "非法 URL 返回空串(调用方须拒绝)");
ok(agent.keyEnvName("foo-bar") === "RL_FOO_BAR_API_KEY", "key_env 命名与现有 secrets 约定一致");

console.log("\n【生成的 sites.yaml 条目】");
const block = agent.buildYamlBlock({
  siteName: "foo", website: "https://foo.com", baseUrl: "https://api.foo.com/v1",
  parser: "newapi", keyEnv: "RL_FOO_API_KEY",
});
for (const p of ['name: "foo"', 'base_url: "https://api.foo.com/v1"', "enabled: true",
  'parser: "newapi"', 'key_env: "RL_FOO_API_KEY"']) ok(block.includes(p), "条目含 " + p);
ok(!block.includes("sk-") && !block.includes("API_KEY="), "YAML 条目不含任何密钥");
ok(block.includes("官网 https://foo.com"), "官网链接写进 notes 留痕");

console.log("\n【密文解密(与 worker 侧加密互认)】");
const keyBuf = Buffer.from("a1b2c3d4".repeat(8), "hex");
const iv = crypto.randomBytes(12);
const c = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
const ct = Buffer.concat([c.update("sk-roundtrip-123456", "utf8"), c.final()]);
const enc = Buffer.concat([iv, ct, c.getAuthTag()]).toString("base64");
ok(agent.decryptKey(enc, keyBuf) === "sk-roundtrip-123456", "worker 格式密文可解密回原文");
ok(!String(enc).includes("sk-roundtrip"), "密文本身不含明文");

console.log("\n【安全边界:源码级断言】");
const src = fs.readFileSync(__dirname + "/relaylens/probe/scripts/auto-onboard.cjs", "utf8");
ok(!src.includes('"--task=billing"'), "自动流程绝不跑真实扣费的 billing");
ok(src.includes("--task=health") && src.includes("--task=price"), "只跑 health/price 免费探针");
ok(src.includes("schedulerRunning") && src.includes("铁律 11"), "检测常驻调度器并拒绝覆盖旧名单");
ok(src.includes("rollback") && src.includes("beforeSecrets"), "失败时回滚配置与密钥文件");
ok(src.includes("sanitizeError") && !/console\.log\([^)]*apiKey/.test(src), "日志不打印明文 key");
ok(agent.sanitizeError("Bearer sk-secret-abc failed") === "Bearer *** failed", "错误信息里的 Bearer 凭据被打码");

console.log("\nauto_onboard: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
