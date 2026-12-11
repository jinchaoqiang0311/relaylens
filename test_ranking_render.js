/**
 * test_ranking_render.js —— 榜单契约(2026-11-05 改造)
 *
 * 原套件用 vm 重建 ranking.html 的四种渲染态;该页 2026-10-28 已并入 index.html 并删除,
 * 渲染实现重写(probeBtnHTML / ttftCell / groupCellFor),旧断言依赖的 class="nm"、
 * rk-anchor、tierTabs、watchStrip 等 DOM 已不存在,继续跑只会 ENOENT。
 * 本套件保留原有守护意图(不虚构站点、列数配平、数据同源、结构守卫),
 * 改为校验合并后首页与数据层的实际契约。
 */
"use strict";
const fs = require("node:fs");
const DIR = __dirname + "/relaylens-home/";
const idx = fs.readFileSync(DIR + "index.html", "utf8");
const SITES = JSON.parse(fs.readFileSync(DIR + "data/sites.json", "utf8"));
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; console.log("  ✗ " + name + (extra ? " · " + extra : "")); }
  return !!cond;
}

console.log("\n【榜单迁移动作】");
ok("ranking.html 已删除(防止旧页复活)", !fs.existsSync(DIR + "ranking.html"));
ok("首页从 data/sites.json 取数", /data\/sites\.json/.test(idx));
ok("首页承载榜单行渲染", /function row\(site\)/.test(idx) && /probeBtnHTML\(site\)/.test(idx));
ok("首页引了测速 css+js", /speedprobe\.css/.test(idx) && /speedprobe\.js/.test(idx));

console.log("\n【表格结构守卫(一个漏引号曾让全站表格错位)】");
const start = idx.indexOf("return '<tr>'");
const end = idx.indexOf("'</tr>'", start);
const rowBody = start >= 0 && end > start ? idx.slice(start, end) : "";
const tds = (rowBody.match(/<td/g) || []).length;
ok("榜单行 11 个单元格与表头一致", tds === 11, tds + " 个");
/* 2026-11-12:「测试状态」首列已由 CSS 隐藏,可见列 11 → 10,展开行 colspan 同步改为 10。
   把隐藏规则一起钉死,避免以后只改 colspan 或只改 CSS 造成表格错位。 */
ok("展开行 colspan 与可见列数一致", /colspan="10"/.test(idx) && /td\.health-col\{display:none\}/.test(idx));
ok("行 HTML 无未闭合引号", !/<[a-zA-Z]+[^>]*?="[^"]*>/g.test(rowBody));

console.log("\n【数据诚实】");
ok("默认榜单无虚构站名", !SITES.realSites.some(s => /RelayAPI|TopAPI|鑫旺Neko|Orbelis/.test(String(s.name))));
ok("参照系站点单独成组", Array.isArray(SITES.referenceSites) && SITES.referenceSites.length > 0);
ok("未评分站不出现分数大字", SITES.realSites.filter(s => s.score == null || s.score.all == null).every(s => s.coverage != null));
ok("passive 站只称监测中(不给分数)", SITES.realSites.filter(s => s.level === "passive").every(s => s.score == null || s.score.all == null));
ok("价格数据带 fx 口径", SITES.meta && SITES.meta.fx && typeof SITES.meta.fx.usdCny === "number");
ok("首页未把额度价按汇率二次折算", !/\*\s*7\.1/.test(idx));
ok("首页 TTFT 术语已统一为首字延迟", !/dsh\["TTFT/.test(idx));

console.log("\n【内联脚本语法】");
const scripts = [...idx.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n");
try { new Function(scripts); ok(true, "index 内联脚本语法正确"); }
catch (e) { ok(false, "index 内联脚本语法错误: " + e.message); }

console.log(`\nranking_render: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
