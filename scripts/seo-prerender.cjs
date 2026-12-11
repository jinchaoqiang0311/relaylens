/**
 * seo-prerender.cjs —— 构建期静态内容预渲染(SEO 可索引内容层)
 *
 * 背景:relaylens-home/ 里首页榜单、详情、报告、黑名单的真实内容都由 JS fetch 后渲染,
 *      不执行 JS 的爬虫(百度 / 多数 AI 爬虫)抓到的是空壳。本模块在 build-relay.js
 *      把源码复制进 dist-relay.tmp 之后、生成 sitemap 之前,往构建产物里注入同源静态 HTML。
 *
 * 铁律(与 AGENTS.md 一致):
 *   - 所有数字只取自 data/sites.json / 页面自身的 POSTS / ARCHIVES,不编造、不补全;
 *   - 空值区分「未测 / 未声明」,passive 站不给分数、不把「疑似」升级为结论;
 *   - 静态内容只是「同源兜底」,页面 JS 加载成功后会覆盖同名容器,不改变交互版行为。
 *
 * 返回 extraUrls:需要额外写进 sitemap.xml 的路径化详情页。
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/* 收录站点的真实 logo，与首页 index.html 的 SITE_LOGOS 保持一致 */
const SITE_LOGOS = {
  aixoras: "assets/logos/aixoras.png",
  aicost: "assets/logos/aicost.png",
  memecode: "assets/logos/memecode.ico",
  uuapi: "assets/logos/uuapi.svg",
  fluxionai: "assets/logos/fluxionai.svg",
  hahacode: "assets/logos/hahacode.svg",
  uptoken: "assets/logos/uptoken.svg",
  heyroute: "assets/logos/heyroute.png",
  tokenshop: "assets/logos/tokenshop.png"
};
function slug(s) {
  return String(s == null ? "" : s).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "site";
}
/* 从源码里求值一个纯字面量数组(var NAME=[...]);失败返回 []，绝不中断构建。 */
function evalArray(src, name) {
  const m = src.match(new RegExp("var " + name + "=\\["));
  if (!m) return [];
  const i = m.index, j = src.indexOf("\n];", i);
  if (j < 0) return [];
  const ctx = {};
  try { vm.runInNewContext(src.slice(i, j + 3), ctx); } catch (e) { return []; }
  return Array.isArray(ctx[name]) ? ctx[name] : [];
}
const read = p => fs.readFileSync(p, "utf8");
const write = (p, s) => fs.writeFileSync(p, s, "utf8");

module.exports = function prerender(opts) {
  const { OUT, SRC, base, lastmodDate } = opts;
  const data = JSON.parse(read(path.join(OUT, "data", "sites.json")));
  const sites = data.realSites || [];
  const updated = String((data.meta && data.meta.updated) || lastmodDate || "").slice(0, 10);
  const byName = new Map(sites.map(s => [String(s.name), s]));
  const detailDir = path.join(OUT, "data", "details");
  const detailKeys = fs.existsSync(detailDir)
    ? fs.readdirSync(detailDir).filter(f => f.endsWith(".json")).map(f => f.slice(0, -5))
    : [];
  const detailFile = k => "detail-" + slug(k) + ".html";
  const out = f => path.join(OUT, f);

  /* ---------- 1) 首页榜单:静态表格行(无 JS 时也有一份可读的同源榜单) ---------- */
  const idxPath = out("index.html");
  const idx = read(idxPath);
  if (idx.includes('<tbody id="provider-rows"></tbody>')) {
    const num = (v, suffix, empty) => v == null || v === "" ? (empty || "未测") : esc(v) + (suffix || "");
    const rows = sites.map(s => {
      const key = String(s.name);
      const logo = SITE_LOGOS[key.toLowerCase()];
      const logoHTML = logo
        ? '<span class="provider-logo has-img"><img src="' + esc(logo) + '" alt="' + esc(key) + ' logo" loading="lazy"></span>'
        : "";
      const href = detailKeys.includes(key) ? detailFile(key) : "detail.html?site=" + encodeURIComponent(key);
      const au = s.audit || {};
      const score = s.level === "passive" ? "监测中(未出分)" : num(s.score && s.score.all, " 分", "数据不足");
      const fp = s.fp === "pass" ? "实测通过" : s.fp === "fail" ? "复核信号,待复核" : "未测";
      const mainGroup = [s.priceGroup && ("分组 " + s.priceGroup), s.priceModel && ("模型 " + s.priceModel)]
        .filter(Boolean).map(esc).join(" · ") || "未声明";
      const verified = au.verified > 0
        ? esc(au.verified) + " 笔 · 匹配 " + (au.matchPct == null ? "未测" : esc(au.matchPct) + "%")
        : "未测";
      return "<tr>" +
        '<td class="health-col">' + (s.level === "billing" ? "已实测(账单级)" : "仅监测") + "</td>" +
        '<td class="provider-cell"><div class="provider-main">' + logoHTML + '<a href="' + href + '">' + esc(key) + "</a></div></td>" +
        '<td class="score-cell">' + score + "</td>" +
        '<td class="truth-cell">' + fp + "</td>" +
        '<td class="grp-cell">' + mainGroup + " · 到手价 " + esc(s.price || "未测") + "</td>" +
        "<td>" + esc(s.price || "未测") + "</td>" +
        "<td>" + num(s.avail, "%") + "</td>" +
        "<td>" + num(s.ttft, "s") + "</td>" +
        "<td>" + num(s.cache, "%") + "</td>" +
        "<td>" + verified + "</td>" +
        '<td><a class="detail-button" href="' + href + '">站点详情 →</a></td>' +
        "</tr>";
    }).join("\n");
    write(idxPath, idx
      .replace('<tbody id="provider-rows"></tbody>', '<tbody id="provider-rows">\n' + rows + "\n</tbody>")
      .replace('<span class="count" id="result-count">加载中…</span>',
        '<span class="count" id="result-count">显示 ' + sites.length + " / " + sites.length + " 家 · 快照 " + esc(updated) + "</span>")
    );
  }

  /* ---------- 2) 报告页:静态卡片 + 全文归档(POSTS 来自页面自身,不另维护) ---------- */
  const repPath = out("reports.html");
  const repSrc = read(path.join(SRC, "reports.html"));
  const posts = evalArray(repSrc, "POSTS");
  let rep = read(repPath);
  if (posts.length) {
    const cards = posts.map(p =>
      '<article class="post-card" style="border:1px solid var(--line);border-radius:12px;padding:16px;background:#fff">' +
      '<h2 style="font-size:16px;margin:0 0 6px"><a href="reports.html#' + esc(p.id) + '">' + esc(p.title) + "</a></h2>" +
      '<p style="font-size:12px;color:var(--sub);margin:0 0 8px">' + esc(p.date) + " · " + esc(p.read) + " · " + esc(p.impact) + "</p>" +
      "<p style=\"margin:0 0 8px\">" + esc(p.excerpt) + "</p>" +
      '<p style="font-size:12px;color:var(--faint);margin:0">证据批次:' + (p.evidence || []).map(esc).join("、") + "</p>" +
      "</article>").join("\n");
    const archive = posts.map(p =>
      '<article class="article" id="' + esc(p.id) + '" style="margin:0 0 40px">' +
      "<h2>" + esc(p.title) + "</h2>" +
      '<p style="color:var(--sub);font-size:13px">' + esc(p.date) + " · " + esc(p.read) + " · " + esc(p.impact) + "</p>" +
      "<p>" + esc(p.excerpt) + "</p>" +
      String(p.body || "") +
      '<p style="font-size:12px;color:var(--faint)">证据批次:' + (p.evidence || []).map(esc).join("、") + "</p>" +
      "</article>").join("\n");
    rep = rep.replace('<div class="posts" id="postList"></div>',
      '<div class="posts" id="postList">\n' + cards + "\n</div>");
    rep = rep.replace("</footer>",
      '<section class="wrap" id="seo-archive" style="padding:28px 0 48px">' +
      "<h2>实测报告全文归档</h2>" +
      '<p style="color:var(--sub);font-size:13px">以下为本站已发布报告的完整正文,与上方交互卡片同源;每篇均附证据批次号。</p>' +
      archive + "</section>\n</footer>");
    write(repPath, rep);
  }

  /* ---------- 3) 黑名单:静态档案(ARCHIVES 来自页面自身) ---------- */
  const blPath = out("blacklist.html");
  const archives = evalArray(read(path.join(SRC, "blacklist.html")), "ARCHIVES");
  if (archives.length) {
    const cards = archives.map(a =>
      '<article class="arch-card" style="border:1px solid var(--line);border-radius:12px;padding:16px;background:#fff;margin-bottom:14px">' +
      "<h2 style=\"font-size:16px;margin:0 0 6px\">" + esc(a.name) + " · " + esc(a.stateText) + "</h2>" +
      '<p style="font-size:12px;color:var(--sub);margin:0 0 8px">列入日期 ' + esc(a.listed) +
      (a.loss != null ? " · 用户举报累计受损约 ¥" + esc(a.loss) : "") + "</p>" +
      '<ul style="margin:0 0 8px 18px">' + (a.facts || []).map(f => "<li>" + String(f) + "</li>").join("") + "</ul>" +
      ((a.timeline || []).length
        ? '<ol style="margin:0 0 8px 18px">' + a.timeline.map(t => "<li>" + esc(t[1]) + " · " + esc(t[2]) + " — " + esc(t[3]) + "</li>").join("") + "</ol>"
        : "") +
      (a.note ? '<p style="margin:0 0 6px">' + esc(a.note) + "</p>" : "") +
      '<p style="font-size:12px;color:var(--faint);margin:0">证据:' + (a.evidence || []).map(esc).join("、") + "</p>" +
      "</article>").join("\n");
    write(blPath, read(blPath).replace('<div class="archives" id="archives"></div>',
      '<div class="archives" id="archives">\n' + cards + "\n</div>"));
  }

  /* ---------- 4) 详情页路径化:每站一个静态页,自引用 canonical + 进 sitemap ----------
     模板取构建产物里的 detail.html(已含 canonical / OG / JSON-LD / 导航 / 统计),
     只改 URL、标题、描述、H1 与三段站点变量,不动渲染逻辑。                              */
  const tplPath = out("detail.html");
  const tpl = read(tplPath);
  const tplAbs = base + "/detail.html";
  const extraUrls = [];
  for (const key of detailKeys) {
    const s = byName.get(key) || {};
    /* 静态摘要必须与详情页 JS 消费的 data/details/<站>.json 同源:
       realSites[].audit 是探针抽样核验、details[].audit 是管理面全量逐笔对账,
       两者口径不同(实测 aicost 40 笔/100% vs 1854 笔/66.1%)。
       用错源会让同一页出现两个互相矛盾的「逐笔对账」数字。 */
    let det = null;
    try { det = JSON.parse(read(path.join(detailDir, key + ".json"))).details[key] || null; } catch (e) { det = null; }
    if (!det) det = { audit: s.audit || {}, score: s.score || {}, metrics: {}, commerce: s.commerce || {} };
    const au = det.audit || {}, c = det.commerce || {}, m = det.metrics || {}, sc = det.score || {};
    const file = detailFile(key);
    const url = base + "/" + file;
    const title = key + " 实测详情 · 价格 / 逐笔对账 / 可用性 · RelayLens";
    const bits = [
      "数据层:" + (s.level === "billing" ? "账单级实测" : "免费监测(未出分)"),
      sc.all != null ? "综合评分 " + sc.all : "综合评分未出",
      "榜单主口径输入到手价 " + (s.price || "未测"),
      m.ttft == null ? "首字延迟 P50 未测" : "首字延迟 P50 " + (m.ttft / 1000).toFixed(1) + "s",
      m.avail7d == null ? "近 7 日可用率 未测" : "近 7 日可用率 " + m.avail7d + "%",
      au.verified > 0 ? "逐笔对账 " + au.verified + " 笔,匹配率 " + (au.matchPct == null ? "未测" : au.matchPct + "%") : "暂无逐笔对账",
    ].filter(Boolean);
    const desc = "RelayLens 对 " + key + " 的中转站实测档案。" + bits.join(" · ") +
      "。每个数字可回溯到证据批次号,快照更新于 " + updated + "。";
    const summary =
      '<section class="wrap" id="seo-static-summary" style="padding:24px 0 40px">' +
      "<h2>" + esc(key) + " 实测摘要</h2>" +
      "<p>" + esc(desc) + "</p>" +
      "<ul>" +
      "<li>起充金额:" + esc(c.minTopUp || "未声明") + "</li>" +
      "<li>充值比例:" + esc(c.ratio || "未声明") + "</li>" +
      "<li>支付方式:" + esc(c.pay || "未声明") + "</li>" +
      "<li>实测分组:" + esc((m.measuredGroup && m.measuredGroup.group) || "未测") + "</li>" +
      "<li>近 7 日可用率:" + (m.avail7d == null ? "未测" : esc(m.avail7d) + "%") + "</li>" +
      "</ul>" +
      '<p><a href="index.html">← 返回中转站榜单</a> · <a href="method.html">指标口径与证据等级</a></p>' +
      "</section>";
    let html = tpl.split(tplAbs).join(url);
    /* 模板 detail.html 是 noindex 的参数交互页;静态详情页必须去掉这条指令,
       否则路径化页面全部退出索引(构建产物继承,很容易漏)。 */
    html = html.replace(/\s*<meta name="robots" content="noindex,follow">/g, "");
    html = html
      .replace(/<title>[^<]*<\/title>/, "<title>" + esc(title) + "</title>")
      .replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + esc(desc) + '">')
      .replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + esc(title) + '">')
      .replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + esc(desc) + '">')
      .replace(/<a href="index\.html">首页<\/a> \/  \/ 站点详情/,
        '<a href="index.html">首页</a> / ' + esc(key) + " / 站点详情")
      .replace('id="shName">RelayAPI<', 'id="shName">' + esc(key) + "<")
      /* 不改 DEFAULT_SITE(演示数据字典的键):把真实站名注册成一份同形占位,
         让同步渲染阶段 siteName=真实站名、D 有对象可渲染而不抛
         "Cannot read properties of undefined (reading 'ab')";异步切片到达后
         applySyncDetail 会用真实数据整体覆盖。 */
      .replace('var requested=qs.site||"";',
        "var requested=qs.site||" + JSON.stringify(key) + ";\nif(!DETAIL[requested])DETAIL[requested]=DETAIL[DEFAULT_SITE];")
      .replace("var isFallback=!!requested&&!DETAIL[requested];", "var isFallback=false;")
      .replace("</footer>", summary + "\n</footer>");
    write(out(file), html);
    extraUrls.push({ file, lastmod: updated });
  }

  /* ---------- 5) 产物内链:静态出现的 ?site= 链接改指路径化详情页 ----------
     只改 HTML 属性里的双引号链接,不碰 JS 字符串(JS 动态生成的链接仍走参数页,
     参数页本身已 noindex,不会与静态页争索引)。                                  */
  const keyToFile = new Map(detailKeys.map(k => [k, detailFile(k)]));
  for (const f of fs.readdirSync(OUT).filter(x => x.endsWith(".html"))) {
    const p = out(f);
    let h = read(p);
    const next = h.replace(/href="detail\.html\?site=([^"]+)"/g, (m, raw) => {
      let k = raw;
      try { k = decodeURIComponent(raw); } catch (e) { /* 保留原样 */ }
      return keyToFile.has(k) ? 'href="' + keyToFile.get(k) + '"' : m;
    });
    if (next !== h) write(p, next);
  }

  return { extraUrls, detailCount: detailKeys.length, indexRows: sites.length, posts: posts.length, archives: archives.length };
};
