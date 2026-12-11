/* 全站顶部快捷入口回归(2026-11-05)。
   背景:登录/注册/站长入驻/数据 API 原先各页各写一份,切页就消失,且登录/注册是
   href="#" 死链。现由 build-relay.js 的 GLOBAL_ACTIONS 单点定义、构建期注入,
   源码各页同步同一片段(本地预览=产物)。本套件锁死「每页都在、只有一份、能点」。 */
const fs = require("fs");
const path = require("path");
let pass = 0, fail = 0;
function ok(c, m) { if (c) pass++; else { fail++; console.log("FAIL " + m); } }

const ROOT = __dirname;
const SRC = path.join(ROOT, "relaylens-home");
const build = fs.readFileSync(path.join(ROOT, "build-relay.js"), "utf8");

const m = build.match(/const GLOBAL_ACTIONS = (`[\s\S]*?`);/);
ok(!!m, "build-relay.js 里能找到 GLOBAL_ACTIONS(改名/换写法了先改本测试)");
const ACTIONS = m ? eval(m[1]) : "";

/* —— 片段自身:三个入口都是真实可点的,不靠 JS 才出现 —— */
ok(ACTIONS.includes('<a class="rl-act" href="api.html">数据 API</a>'), "操作条含 数据 API 真实链接");
ok(ACTIONS.includes('<a class="rl-act" href="onboarding.html">站长入驻</a>'), "操作条含 站长入驻 真实链接");
ok(ACTIONS.includes('<a class="rl-act" href="claim.html">认领站点</a>'), "操作条含 认领站点 真实链接(与入驻同族,不再只散落在页脚)");
ok(ACTIONS.includes('data-rl-login') && ACTIONS.includes("登录 / 注册"), "操作条含 登录/注册 合并入口");
/* 只数 .rl-act 按钮本身;外层容器是 .rl-actions,别把它算进来 */
ok((ACTIONS.match(/class="rl-act(?: |")/g) || []).length === 4, "操作条恰好四个入口(数据 API/站长入驻/认领站点/登录)");
ok(!ACTIONS.includes('href="#"'), "操作条无 href=\"#\" 死链(注册已停用,不再放点不动的按钮)");
ok(ACTIONS.includes('role="group"') && ACTIONS.includes('aria-label="全站快捷入口"'), "操作条有读屏语义");

/* —— 构建期确实重注,且幂等 —— */
ok(build.includes("html = html.replace(/\\n?<!-- global-actions -->"), "构建期先清旧片段(幂等)");
ok(/html = html\.replace\("<\/nav>", "<\/nav>\\n<!-- global-actions -->/.test(build), "构建期在顶部 </nav> 后重注片段");
let sim = fs.readFileSync(path.join(SRC, "index.html"), "utf8");
sim = sim.replace(/\n?<!-- global-actions -->[\s\S]*?<!-- \/global-actions -->\n?/g, "");
sim = sim.replace("</nav>", "</nav>\n<!-- global-actions -->\n" + ACTIONS + "\n<!-- /global-actions -->");
ok((sim.match(/class="rl-actions"/g) || []).length === 1, "构建重注后操作条恰好一份");
ok(sim.includes(ACTIONS), "构建重注后与源码片段逐字一致");

/* —— 逐页:有导航的页面必须常显,无导航的兜底页不硬塞 ——
   2026-11-12:比对前统一 CRLF → LF。各页源码换行由编辑器/编辑工具决定,
   CRLF 与 LF 不影响 HTML 渲染,却会让「逐字相等」误报(实际发生过两次)。
   归一化后仍是逐字比较,片段内容漂移照样会红。 */
const normEol = x => String(x).replace(/\r\n/g, "\n");
const pages = fs.readdirSync(SRC).filter(f => f.endsWith(".html") && f !== "ops.html");
const withNav = pages.filter(f => /<nav\b/.test(fs.readFileSync(path.join(SRC, f), "utf8")));
ok(withNav.length >= 11, "带顶部导航的页面数合理(" + withNav.length + ")");
for (const f of pages) {
  const s = fs.readFileSync(path.join(SRC, f), "utf8");
  if (!/<nav\b/.test(s)) {
    ok(!s.includes("class=\"rl-actions\""), f + " 无导航兜底页不挂操作条(既定设计)");
    continue;
  }
  ok(normEol(s).includes(normEol(ACTIONS)), f + " 源码含统一操作条(本地预览=产物)");
  ok((s.match(/class="rl-actions"/g) || []).length === 1, f + " 操作条恰好一份");
  const header = (s.match(/<header\b[^>]*>[\s\S]*?<\/header>/) || [""])[0];
  ok(header.includes("class=\"rl-actions\""), f + " 操作条在 <header> 内(滚动时随顶栏常显)");
  ok(header.indexOf("</nav>") < header.indexOf("class=\"rl-actions\""), f + " 操作条紧随主导航之后");
  ok(!/href="#">\s*(登录|注册)\s*<\/a>/.test(s), f + " 已无 登录/注册 href=\"#\" 死链");
  ok(!s.includes('<div class="top-actions">'), f + " 旧的单页 top-actions 已清理");
  ok((s.match(/src="assets\/auth\.js"/g) || []).length === 1, f + " 引入且只引入一次 auth.js");
  ok((s.match(/src="assets\/global-actions\.js"/g) || []).length === 1, f + " 引入且只引入一次 global-actions.js");
  if (f === "onboarding.html" || f === "claim.html") {
    ok(s.indexOf('src="assets/auth.js"') < s.indexOf("RELAYLENS_FORM_ENDPOINT"),
       f + " auth.js 仍在 RELAYLENS_FORM_ENDPOINT 之前(否则表单退回邮件降级)");
  }
}

/* —— 行为与样式资产 —— */
const ga = fs.readFileSync(path.join(SRC, "assets", "global-actions.js"), "utf8");
ok(ga.includes("[data-rl-login]") && ga.includes("rlLogin("), "共享脚本接管登录按钮");
ok(ga.includes("rlSession(") && ga.includes("rlLogout"), "共享脚本按登录态切换为退出登录");
ok(!ga.includes("createElement(\"div\")"), "共享脚本不生成入口 HTML(无 JS 也常显)");
const css = fs.readFileSync(path.join(SRC, "assets", "theme-relayindex.css"), "utf8");
ok(css.includes(".rl-actions") && css.includes("flex:0 0 auto"), "共享样式锁定操作条不被 flex:1 导航挤出视口");
ok(fs.readFileSync(path.join(SRC, "api.html"), "utf8").includes("var RL_API_BASE="), "api.html 既有 API Key 弹窗占位未被破坏");

console.log("global_actions: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
