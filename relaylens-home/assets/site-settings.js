/* RelayLens 前台消费站点运营设置覆盖层(2026-11-09)。
   只影响展示:置顶/隐藏/徽章/合作标/避坑公告/排序微调;绝不改评分、价格等实测数字。
   数据优先来自同源公开只读端点 api/v1/site-settings(后台保存即生效),
   失败时(离线预览 / GitHub Pages 无 API)回退到 data/site-settings.json(后台可导出)。
   两者都取不到时完全静默,不改变任何页面行为。 */
(function () {
"use strict";
var MAX_WAIT = 12;

function siteFromRow(row) {
  var a = row.querySelector('a[href*="detail.html?site="]') || row.querySelector("[data-site]");
  if (!a) return "";
  var href = a.getAttribute("href") || "";
  var m = href.match(/[?&]site=([^&]+)/);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
  return a.getAttribute("data-site") || "";
}
function badge(text, bg, fg) {
  var s = document.createElement("span");
  s.className = "rl-setting-badge";
  s.textContent = text;
  s.style.cssText = "display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;line-height:1.6;vertical-align:middle;background:" + bg + ";color:" + fg;
  return s;
}
/* 返回本行附带的公告行(若有),交给排序逻辑与数据行一起搬动 */
function applyRow(row, conf) {
  var d = conf.display || {}, p = conf.profile || {};
  if (d.hidden) { row.style.display = "none"; return null; }
  var nameCell = row.querySelector(".provider-name"), note = null;
  if (nameCell) {
    if (d.badge) nameCell.appendChild(badge(d.badge, "#fff1e9", "#c8431f"));
    if (d.partner) nameCell.appendChild(badge("合作推广", "#eef2ff", "#4338ca"));
    if (d.featured) nameCell.appendChild(badge("置顶推荐", "#fff7d6", "#92400e"));
  }
  if (p.notice) {
    note = document.createElement("tr");
    var td = document.createElement("td");
    td.colSpan = row.children.length || 11;
    td.style.cssText = "background:#fff8f1;color:#92400e;font-size:12.5px;padding:8px 14px;border-left:3px solid #e8502e";
    td.textContent = "运营提示:" + p.notice;
    note.appendChild(td);
    if (row.parentNode) row.parentNode.insertBefore(note, row.nextSibling);
  }
  row.setAttribute("data-rl-bias", String(Number(d.rank_bias) || 0));
  return note;
}
function apply(settings) {
  var tbody = document.getElementById("provider-rows");
  if (!tbody) return false;
  var rows = [].slice.call(tbody.querySelectorAll("tr")).filter(function (r) {
    return !r.classList.contains("recon-row") && siteFromRow(r);
  });
  if (!rows.length) return false;
  var ads = [];
  /* 数据行 + 其后的展开行/公告行必须成组搬动,否则「实测详情」展开会错位 */
  var groups = rows.map(function (r, i) {
    var extras = [], note = null, conf = settings[siteFromRow(r)];
    if (conf) {
      note = applyRow(r, conf);
      var slot = (conf.display || {}).ad_slot;
      if (slot) ads.push(slot);
    }
    var n = r.nextElementSibling;
    while (n && (n.classList.contains("recon-row") || n === note)) { extras.push(n); n = n.nextElementSibling; }
    return { main: r, extras: extras, i: i, bias: Number(r.getAttribute("data-rl-bias")) || 0 };
  });
  groups.sort(function (a, b) { return (b.bias - a.bias) || (a.i - b.i); });
  groups.forEach(function (g) {
    tbody.appendChild(g.main);
    g.extras.forEach(function (x) { tbody.appendChild(x); });
  });
  if (ads.length && tbody.parentNode && tbody.parentNode.parentNode) {
    var box = document.createElement("div");
    box.style.cssText = "margin:10px 0;padding:10px 14px;background:#f7f5f1;border:1px dashed #d8d4cb;border-radius:6px;font-size:12.5px;color:#57534e";
    box.textContent = ads[0];
    tbody.parentNode.parentNode.insertBefore(box, tbody.parentNode);
  }
  return true;
}
/* 详情页:URL 带 ?site= 时显示运营提示/合作标,不动其它 DOM */
function detailNotice(settings) {
  var m = location.search.match(/[?&]site=([^&]+)/);
  if (!m) return;
  var name; try { name = decodeURIComponent(m[1]); } catch (e) { name = m[1]; }
  var conf = settings[name]; if (!conf) return;
  var texts = [], p = conf.profile || {}, d = conf.display || {};
  if (p.notice) texts.push("运营提示:" + p.notice);
  if (d.partner) texts.push("合作推广位");
  if (!texts.length) return;
  var box = document.createElement("div");
  box.style.cssText = "max-width:1100px;margin:12px auto;padding:10px 14px;background:#fff8f1;border-left:3px solid #e8502e;border-radius:5px;font-size:12.5px;color:#92400e";
  box.textContent = texts.join(" · ");
  document.body.insertBefore(box, document.body.firstChild);
}
function run(settings, attempt) {
  if (apply(settings)) return;
  if (attempt < MAX_WAIT) setTimeout(function () { run(settings, attempt + 1); }, 250);
}
async function loadSettings() {
  /* 后台保存后立即生效,不需要重新构建发布;端点不可用时退回静态导出 */
  try {
    var a = await fetch("api/v1/site-settings", { cache: "no-store" });
    if (a.ok) {
      var k = await a.json();
      if (k && Object.keys(k.settings || {}).length) return k.settings;
    }
  } catch (e) { /* 离线 / 纯静态托管 */ }
  try {
    var s = await fetch("data/site-settings.json", { cache: "no-store" });
    if (s.ok) { var j = await s.json(); return j.settings || {}; }
  } catch (e) { /* 无静态导出 */ }
  return {};
}
(async function () {
  var settings = await loadSettings();
  if (!Object.keys(settings).length) return;
  detailNotice(settings);
  run(settings, 0);
})();
})();
