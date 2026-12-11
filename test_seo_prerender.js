/* SEO 可索引内容层回归(2026-11-12)。
   背景:此前首页/详情/报告/黑名单正文全靠 JS 渲染,百度等不执行 JS 的爬虫抓到空壳;
        修复走 build-relay.js + scripts/seo-prerender.cjs 的构建期预渲染。
   本套件锁死最容易静默回归的三类事故:
     ① 路径化详情页继承了参数页的 noindex(本项目实际踩过:8 个页面会全部退出索引);
     ② sitemap 漏收路径化详情页 / 又收了 noindex 页;
     ③ noindex 只停留在「构建期约定」,产物里没有真正的 robots meta。
   dist-relay/ 存在时才校验产物,clean checkout 也能跑。 */
"use strict";
const fs = require("fs");
const path = require("path");
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL " + m); } };
const read = p => fs.readFileSync(path.join(__dirname, p), "utf8");
const build = read("build-relay.js");
const pre = read("scripts/seo-prerender.cjs");
const cfg = JSON.parse(read("site.config.json"));

console.log("【构建脚本:SEO 注入点】");
ok(build.includes("scripts/seo-prerender.cjs"), "build-relay.js 调用预渲染模块");
ok(build.includes("PARAM_ONLY_PAGES") && build.includes("SITEMAP_EXCLUDE"), "参数页与 sitemap 排除清单已声明");
ok(build.includes('content="noindex,follow"'), "noindex 页注入真实 robots meta");
ok(build.includes("application/ld+json"), "构建期注入 JSON-LD");
ok(build.includes("@type\": \"BreadcrumbList") || build.includes('"@type": "BreadcrumbList"'), "JSON-LD 含 BreadcrumbList");
ok(build.includes("Sitemap: ${base}/sitemap.xml"), "robots-snippet 仍声明 relay sitemap");
ok(build.includes("if (!seo.detailCount) throw"), "预渲染 0 个详情页会中止构建(参数页已 noindex)");

console.log("【预渲染模块:数据与指令守卫】");
ok(pre.includes('content="noindex,follow"') && pre.includes("html.replace"), "静态详情页会剥离模板的 noindex");
ok(pre.includes("DETAIL[DEFAULT_SITE]"), "详情页注入演示数据占位,避免 D 为 undefined 抛错");
ok(pre.includes('path.join(detailDir, key + ".json")'), "静态摘要与详情页切片同源(不混用 realSites.audit)");
ok(pre.includes('id="provider-rows"'), "首页静态榜单兜底");
ok(pre.includes("POSTS") && pre.includes("ARCHIVES"), "报告与黑名单正文静态归档");
ok(pre.includes("keyToFile"), "产物内链改指路径化详情页");

console.log("【配置清理】");
ok(!cfg.changefreq || !("ranking.html" in cfg.changefreq), "changefreq 不含已删除的 ranking.html");

console.log("【构建产物】");
const DIST = path.join(__dirname, "dist-relay");
if (!fs.existsSync(path.join(DIST, "sitemap.xml"))) {
  console.log("  (dist-relay 未构建,跳过产物检查)");
} else {
  const sm = fs.readFileSync(path.join(DIST, "sitemap.xml"), "utf8");
  const locs = [...sm.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]);
  const detailPages = fs.readdirSync(DIST).filter(f => /^detail-[a-z0-9-]+\.html$/.test(f));
  ok(detailPages.length > 0, "生成了路径化详情页(" + detailPages.length + " 个)");
  ok(detailPages.every(f => locs.some(u => u.endsWith("/" + f))), "每个路径化详情页都进了 sitemap");
  ok(!["detail.html", "auth.html", "admin.html", "404.html"].some(f => locs.some(u => u.endsWith("/" + f))), "noindex 页不进 sitemap");
  for (const f of detailPages) {
    const h = fs.readFileSync(path.join(DIST, f), "utf8");
    const site = f.slice("detail-".length, -".html".length);
    ok(!/name="robots" content="noindex/.test(h), f + " 未继承 noindex");
    ok(h.includes('rel="canonical" href="' + cfg.base.replace(/\/+$/, "") + "/" + f + '"'), f + " canonical 自引用");
    ok(h.includes('id="shName">' + site + "<"), f + " 静态 H1 是真实站名");
    ok(h.includes("seo-static-summary"), f + " 有静态可读摘要");
  }
  for (const f of ["detail.html", "auth.html", "admin.html", "404.html"]) {
    if (fs.existsSync(path.join(DIST, f))) {
      ok(/name="robots" content="noindex/.test(fs.readFileSync(path.join(DIST, f), "utf8")), f + " 有真实 noindex meta");
    }
  }
  const idx = fs.readFileSync(path.join(DIST, "index.html"), "utf8");
  const tbody = (idx.match(/<tbody id="provider-rows">([\s\S]*?)<\/tbody>/) || ["", ""])[1];
  ok((tbody.match(/<tr>/g) || []).length >= 8, "首页静态榜单行 >= 8");
  ok(idx.includes("application/ld+json"), "首页有 JSON-LD");
  for (const f of fs.readdirSync(DIST).filter(x => x.endsWith(".html"))) {
    const h = fs.readFileSync(path.join(DIST, f), "utf8");
    for (const m of h.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
      let good = true;
      try { JSON.parse(m[1]); } catch (e) { good = false; }
      ok(good, f + " JSON-LD 可解析");
    }
  }
  const rep = fs.readFileSync(path.join(DIST, "reports.html"), "utf8");
  ok(rep.includes("seo-archive"), "报告正文有静态全文归档");
  const bl = fs.readFileSync(path.join(DIST, "blacklist.html"), "utf8");
  ok((bl.match(/class="arch-card"/g) || []).length >= 1, "黑名单档案有静态兜底");
}

console.log(`\nseo_prerender: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
