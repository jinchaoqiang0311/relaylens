/* 全站顶部快捷入口的行为增强(2026-11-05)。
 * 入口 HTML 由 build-relay.js 构建期统一注入到每个带 <nav> 的页面,本文件不生成入口:
 * 即使脚本没加载,「数据 API / 站长入驻 / 认领站点 / 登录」四个按钮依然可见、链接依然可点。
 * 这里只负责登录按钮的交互与登录态文案;账号逻辑一律复用 assets/auth.js。 */
(function () {
  function notify(m) { if (typeof window.toast === "function") window.toast(m); }

  function bind() {
    var btn = document.querySelector("[data-rl-login]");
    if (!btn) return;
    var s = (typeof rlSession === "function") ? rlSession() : null;
    if (s) {
      btn.textContent = "退出登录";
      btn.setAttribute("aria-label", "退出登录");
      btn.onclick = function (e) {
        e.preventDefault();
        if (typeof rlLogout === "function") rlLogout();
        location.reload();
      };
      return;
    }
    btn.onclick = function (e) {
      e.preventDefault();
      if (typeof rlLogin !== "function") { notify("登录组件未加载,请刷新页面重试"); return; }
      /* 登录后刷新,让顶栏切成「退出登录」、评论区等按需显隐的模块同步状态 */
      rlLogin(function () { location.reload(); });
    };
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();
