/* 发布链路与数据诚实回归(2026-11-05 排查修复锁)
 * 1) once 只收 health/price/billing,调度器不得把其它 task 落到价格探针
 * 2) 详情切片必须在构建复制数据之前生成
 * 3) 详情页不得出现合成折线 / 硬编码证据日期 / 「无注入」误判 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
let pass = 0, fail = 0;
const check = (c, m) => { if (c) { pass++; console.log("  ✓ " + m); } else { fail++; console.log("  ✗ " + m); } };
const read = p => fs.readFileSync(path.join(__dirname, p), "utf8");
const cli = read("relaylens/probe/cli.ts");
const sched = read("relaylens/probe/src/scheduler.ts");
const build = read("build-relay.js");
const detail = read("relaylens-home/detail.html");

console.log("【单轮任务白名单】");
check(cli.includes("ONCE_TASKS"), "cli.ts 声明了 once 任务白名单");
check(cli.includes("!ONCE_TASKS.has(t)"), "cli.ts 拒绝非白名单 --task");
check(/new Set<TaskName>\(\["health", "price", "billing"\]\)/.test(cli), "白名单恰好是 health/price/billing");
check(sched.includes("runRound 不支持任务"), "scheduler.ts 对未知 task 显式报错");
check(sched.includes('task === "health" ? runHealth(site) : task === "price" ? runPrice(site) : null'), "调度器不再默认落 runPrice");

console.log("【详情切片进入构建链路】");
check(build.includes("slice-details.cjs"), "build-relay.js 调用详情切片脚本");
check(build.includes("r.status !== 0") && build.includes("中止构建"), "切片失败会中止构建而非静默发布");
const iSlice = build.indexOf("sliceScript");
const iCopy = build.indexOf('fs.cpSync(path.join(SRC, "data")');
check(iSlice >= 0 && iCopy >= 0 && iSlice < iCopy, "切片生成在数据复制之前");

console.log("【详情页数据诚实】");
check(!/Math\.sin\(i\)/.test(detail), "不再用正弦函数合成可用率/TTFT 历史折线");
check(!detail.includes('priceSeries:Array.from'), "不再把价格序列全填 1");
check(!detail.includes('||"2026-09-29"'), "不再硬编码证据日期");
check(detail.includes("暂无可回溯的历史批次序列"), "空序列出诚实空态");
check(detail.includes('ai.textContent="未测"') && detail.includes('pi.innerHTML="未测"'), "注入未测不再冒充「无注入」");
check(!detail.includes('inv?"+"+inv') && !detail.includes('iv?("+"+iv'), "不再用 truthy 判断把未测/0 当「无注入」");
check(detail.includes('inv!=null') && detail.includes('iv!=null') && detail.includes('a.inject==null?"未测"'), "三处注入卡都显式区分未测");

console.log(`\nrelease_pipeline: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
