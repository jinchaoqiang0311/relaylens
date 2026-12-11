/* RelayLens shared account component
 * RL_API_BASE - worker address (fill after deploy; placeholder = honest "not online" prompts)
 * rlSession() / rlLogin(then) / rlApi(method, path, body)
 * 2026-11-09:按注册页设计稿重做弹窗(深色品牌头 / 登录·注册双 Tab / 密码+眼睛 / 或 / GitHub),
 *   新增邮箱+密码注册与登录;原有邮箱验证码、GitHub OAuth 继续保留。
 * 2026-11-09 追加:注册改两步——填资料后先发 6 位邮箱验证码,验过才建号;
 *   待注册资料只留在弹窗闭包里随第二步提交,服务端不暂存明文密码。 */
var RL_API_BASE="https://aipaihangbang.cn/relay/api";

function _rlToast(m) { if (typeof toast === "function") toast(m); else alert(m); }
function rlSession() {
  try {
    var s = JSON.parse(localStorage.getItem("rl_session") || "null");
    if (s && s.expires_at && new Date(s.expires_at) < new Date()) { localStorage.removeItem("rl_session"); return null; }
    return s;
  } catch (e) { return null; }
}
function rlSaveSession(j) { localStorage.setItem("rl_session", JSON.stringify(j)); }
function rlLogout() { localStorage.removeItem("rl_session"); }
function rlApi(method, path, body) {
  return fetch(RL_API_BASE + path, {
    method: method,
    headers: Object.assign({ "Content-Type": "application/json" }, rlSession() ? { Authorization: "Bearer " + rlSession().token } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
}

function _rlErrText(code) {
  return ({
    email_provider_not_configured: "邮箱验证码暂未开通(服务端未配置邮件服务)",
    deprecated: "注册流程已升级,请刷新页面后重试",
    github_oauth_not_configured: "GitHub 登录暂未开通(服务端未配置 OAuth)",
    mail_send_failed: "验证码发送失败,请稍后再试",
    code_mismatch: "验证码不对",
    code_expired: "验证码已过期,请重新获取",
    code_not_found: "请先获取验证码",
    too_many_attempts: "尝试次数过多,请重新获取验证码",
    rate_limited: "请求过于频繁,请稍后再试",
    invalid_email: "邮箱格式不对",
    weak_password: "密码至少 6 位",
    email_taken: "该邮箱已注册,请直接登录",
    invalid_credentials: "邮箱或密码不对",
  })[code] || String(code || "操作失败");
}

async function rlLogin(then) {
  if (!RL_API_BASE) { _rlToast("账号服务尚未上线——部署 api-worker 后回填 RL_API_BASE 即启用"); return; }
  var s = rlSession();
  if (s) { then(s); return; }
  // 保留 query(详情页 ?site=xxx),否则登录回跳会丢站点参数、落回默认站
  localStorage.setItem("rl_return", location.pathname.split("/").pop() + location.search + location.hash);
  var cap = { email: false, password: false, register: false, github: false };
  try { var r = await rlApi("GET", "/auth/config"); if (r.ok) cap = await r.json(); } catch (e) {}
  _rlModal(then, cap);
}

var RL_AUTH_CSS = `
.rl-mask{position:fixed;inset:0;background:rgba(10,15,28,.58);z-index:200;display:flex;align-items:center;justify-content:center;padding:20px;font-family:inherit}
.rl-card{width:100%;max-width:420px;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 24px 70px rgba(8,15,30,.35)}
.rl-head{background:#101623;color:#fff;padding:20px 24px 22px}
.rl-head-top{display:flex;align-items:center;justify-content:space-between}
.rl-brand{display:flex;align-items:center;gap:9px;font-size:19px;font-weight:800;letter-spacing:.3px}
.rl-brand-mark{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:6px;background:#e8502e;color:#fff;font-size:15px}
.rl-close{border:none;background:none;color:#c9d2e3;font-size:24px;line-height:1;cursor:pointer;padding:0 2px}
.rl-head h3{margin:18px 0 6px;font-size:20px;font-weight:700}
.rl-head p{margin:0;font-size:12.5px;color:#aab3c5;line-height:1.6}
.rl-line{height:3px;background:linear-gradient(90deg,#ff8a4c,#e8502e)}
.rl-body{padding:20px 24px 26px}
.rl-tabs{display:flex;gap:14px;border-bottom:1px solid #e6e8ec;margin-bottom:18px}
.rl-tab{border:2px solid transparent;background:none;padding:6px 9px 11px;font-size:14px;color:#8a93a6;cursor:pointer;font-family:inherit}
.rl-tab.is-on{color:#111827;font-weight:700;border-color:#111827;border-radius:5px;padding:4px 8px 8px;margin-bottom:-2px}
.rl-field{margin-bottom:14px}
.rl-field label{display:flex;justify-content:space-between;align-items:center;font-size:13px;font-weight:600;color:#2c3444;margin-bottom:7px}
.rl-field label span{color:#98a2b3;font-weight:400;font-size:12px}
.rl-mask input{width:100%;box-sizing:border-box;height:42px;padding:0 12px;border:1px solid #d8dce4;border-radius:6px;font-size:13.5px;font-family:inherit;color:#111827;outline:none;background:#fff}
.rl-mask input:focus{border-color:#e8502e;box-shadow:0 0 0 3px rgba(232,80,46,.1)}
.rl-mask input::placeholder{color:#a6adba}
.rl-pwd{position:relative}
.rl-pwd input{padding-right:42px}
.rl-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);border:none;background:none;color:#8a93a6;font-size:15px;cursor:pointer;padding:6px 8px;line-height:1}
.rl-primary{width:100%;height:44px;margin-top:4px;border:none;border-radius:6px;background:#e8502e;color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit}
.rl-primary:hover{background:#d8431f}
.rl-or{display:flex;align-items:center;gap:12px;color:#98a2b3;font-size:12px;margin:16px 0}
.rl-or:before,.rl-or:after{content:"";flex:1;height:1px;background:#e6e8ec}
.rl-oauth{width:100%;height:42px;display:flex;align-items:center;justify-content:center;gap:9px;background:#fff;border:1px solid #d8dce4;border-radius:6px;font-size:13.5px;font-weight:600;color:#2c3444;cursor:pointer;font-family:inherit}
.rl-oauth:hover{background:#f7f8fa}
.rl-alt{text-align:center;margin-top:14px;font-size:12.5px}
.rl-alt a{color:#667085;text-decoration:underline;cursor:pointer}
.rl-err{background:#fee4e2;color:#b42318;font-size:12.5px;padding:8px 12px;border-radius:6px;margin-top:12px;line-height:1.6}
.rl-mask .rl-off{opacity:.55;cursor:not-allowed!important;pointer-events:none}
.rl-hint{font-size:12.5px;color:#667085;line-height:1.7;margin:0 0 14px}
.rl-linkrow{display:flex;justify-content:space-between;gap:12px;margin-top:12px}
.rl-link{border:none;background:none;color:#e8502e;cursor:pointer;font-family:inherit;font-size:12.5px;padding:0}
.rl-link:disabled{color:#98a2b3;cursor:default}
@media(max-width:480px){.rl-head{padding:18px}.rl-body{padding:18px}}
`;

var RL_GITHUB_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>';

function _rlModal(then, cap) {
  cap = cap || { email: false, password: false, register: false, github: false };
  var old = document.getElementById("rlLoginMask"); if (old) old.remove();
  if (!document.getElementById("rlAuthStyle")) {
    var st = document.createElement("style"); st.id = "rlAuthStyle"; st.textContent = RL_AUTH_CSS;
    document.head.appendChild(st);
  }
  var m = document.createElement("div");
  m.className = "rl-mask"; m.id = "rlLoginMask";
  m.innerHTML =
    '<div class="rl-card">' +
      '<div class="rl-head"><div class="rl-head-top">' +
        '<span class="rl-brand"><span class="rl-brand-mark">R</span>RelayLens</span>' +
        '<button class="rl-close" id="rlX" aria-label="关闭">×</button></div>' +
        '<h3 id="rlTitle">创建账户</h3><p id="rlSub">注册后可评论、认领站点,数据全部免费</p></div>' +
      '<div class="rl-line"></div>' +
      '<div class="rl-body">' +
        '<div class="rl-tabs" id="rlTabs"><button class="rl-tab" data-tab="login">登录</button>' +
        '<button class="rl-tab is-on" data-tab="register">注册</button></div>' +
        '<div id="rlPwdPane">' +
          '<div id="rlPwdForm">' +
            '<div class="rl-field" id="rlNickWrap"><label>昵称 <span>(可选)</span></label>' +
              '<input id="rlNick" maxlength="32" autocomplete="nickname" placeholder="请输入昵称"></div>' +
            '<div class="rl-field"><label>邮箱</label>' +
              '<input id="rlEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
            '<div class="rl-field"><label>密码</label><div class="rl-pwd">' +
              '<input id="rlPwd" type="password" autocomplete="new-password" placeholder="设置密码(至少 6 位)">' +
              '<button class="rl-eye" id="rlEye" type="button" aria-label="显示密码">◉</button></div></div>' +
            '<button class="rl-primary" id="rlSubmit">注册</button>' +
          '</div>' +
          '<div id="rlRegStep2" style="display:none">' +
            '<p class="rl-hint" id="rlRegHint"></p>' +
            '<div class="rl-field"><label>验证码</label>' +
              '<input id="rlRegCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位验证码" style="letter-spacing:4px"></div>' +
            '<button class="rl-primary" id="rlRegVerify">完成注册</button>' +
            '<div class="rl-linkrow"><button class="rl-link" id="rlRegResend" type="button">重新发送验证码</button>' +
              '<button class="rl-link" id="rlRegBack" type="button">返回修改资料</button></div>' +
          '</div>' +
        '</div>' +
        '<div id="rlCodePane" style="display:none">' +
          '<div class="rl-field"><label>邮箱</label>' +
            '<input id="rlCodeEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
          '<div id="rlCodeStep1"><button class="rl-primary" id="rlSend">发送验证码</button></div>' +
          '<div id="rlCodeStep2" style="display:none"><div class="rl-field">' +
            '<label>验证码</label><input id="rlCode" inputmode="numeric" maxlength="6" placeholder="6 位验证码" style="letter-spacing:4px"></div>' +
            '<button class="rl-primary" id="rlVerify">验证并登录</button></div>' +
        '</div>' +
        '<div class="rl-or" id="rlOr"><span>或</span></div>' +
        '<button class="rl-oauth" id="rlGh">' + RL_GITHUB_SVG + '<span id="rlGhText">使用 GitHub 注册</span></button>' +
        '<div class="rl-alt" id="rlAltWrap"><a id="rlAlt">使用邮箱验证码登录</a></div>' +
        '<div class="rl-err" id="rlErr" style="display:none"></div>' +
      '</div></div>';
  document.body.appendChild(m);

  var $ = function (id) { return m.querySelector("#" + id); };
  var mode = "register";
  var regStep = 1;           // 注册:1=填资料 2=填邮箱验证码
  var pendingReg = null;     // 待注册资料只留弹窗闭包,不落服务端、不落 localStorage
  var err = function (t) { var e = $("rlErr"); e.textContent = t; e.style.display = "block"; };
  var clearErr = function () { $("rlErr").style.display = "none"; };
  var done = function (j) { rlSaveSession(j); m.remove(); _rlToast("登录成功"); if (then) then(j); };
  var busy = function (btn, on) { btn.disabled = on; btn.style.opacity = on ? ".7" : "1"; };

  function render() {
    clearErr();
    var isReg = mode === "register", isCode = mode === "code";
    var inRegCode = isReg && regStep === 2;
    $("rlTabs").style.display = (isCode || inRegCode) ? "none" : "flex";
    $("rlPwdPane").style.display = isCode ? "none" : "block";
    $("rlCodePane").style.display = isCode ? "block" : "none";
    $("rlPwdForm").style.display = (isCode || inRegCode) ? "none" : "block";
    $("rlRegStep2").style.display = inRegCode ? "block" : "none";
    $("rlOr").style.display = (isCode || inRegCode) ? "none" : "flex";
    $("rlGh").style.display = (isCode || inRegCode) ? "none" : "flex";
    $("rlAltWrap").style.display = isCode ? "none" : "block";
    $("rlNickWrap").style.display = isReg ? "block" : "none";
    $("rlPwd").setAttribute("autocomplete", isReg ? "new-password" : "current-password");
    $("rlPwd").placeholder = isReg ? "设置密码(至少 6 位)" : "请输入密码";
    $("rlTitle").textContent = isCode ? "邮箱验证码登录" : (inRegCode ? "验证邮箱" : (isReg ? "创建账户" : "欢迎回来"));
    $("rlSub").textContent = isCode ? "我们会发一封 6 位验证码到你的邮箱" :
      (inRegCode ? "验证码 10 分钟内有效,验证通过后账户即创建" : (isReg ? "注册后可评论、认领站点,数据全部免费" : "登录后继续评论、认领站点"));
    var regOff = isReg && cap.register === false;
    $("rlSubmit").classList.toggle("rl-off", regOff);
    $("rlSubmit").textContent = regOff ? "注册暂未开通(邮件服务未配置)" : (isReg ? "注册" : "登录");
    $("rlGhText").textContent = isReg ? "使用 GitHub 注册" : "使用 GitHub 登录";
    $("rlAlt").textContent = isCode ? "返回邮箱密码登录" : (inRegCode ? "返回登录" : "使用邮箱验证码登录");
    m.querySelector('[data-tab="register"]').classList.toggle("is-on", isReg);
    m.querySelector('[data-tab="login"]').classList.toggle("is-on", !isReg && !isCode);
  }
  function switchMode(next) { mode = next; regStep = 1; pendingReg = null; render(); }
  m.querySelectorAll(".rl-tab").forEach(function (b) {
    b.onclick = function () { switchMode(b.getAttribute("data-tab")); };
  });
  $("rlAlt").onclick = function () {
    if (mode === "code" || regStep === 2) switchMode("login"); else switchMode("code");
  };
  $("rlEye").onclick = function () {
    var p = $("rlPwd"); p.type = p.type === "password" ? "text" : "password";
    this.textContent = p.type === "password" ? "◉" : "◌";
    this.setAttribute("aria-label", p.type === "password" ? "显示密码" : "隐藏密码");
  };

  /* 诚实降级:未配置 OAuth/邮件服务的通道直接禁用,不让人点了才吃到 503。
     注册依赖邮箱验证码(cap.register),密码登录不依赖外部凭据,始终可用。 */
  if (!cap.github) { $("rlGh").classList.add("rl-off"); $("rlGhText").textContent = "GitHub 登录暂未开通"; }
  if (!cap.email) { $("rlSend").classList.add("rl-off"); $("rlSend").textContent = "邮箱验证码暂未开通"; }

  /* 关闭时清掉暂存的待注册密码,不留内存残留 */
  var close = function () { pendingReg = null; m.remove(); };
  $("rlX").onclick = close;
  m.addEventListener("click", function (e) { if (e.target === m) close(); });
  $("rlGh").onclick = function () { if (!cap.github) return; location.href = RL_API_BASE + "/auth/github/start"; };

  $("rlSubmit").onclick = async function () {
    var isReg = mode === "register";
    if (isReg && cap.register === false) { err("邮箱验证码暂未开通,请稍后再试"); return; }
    var email = $("rlEmail").value.trim(), password = $("rlPwd").value;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err("邮箱格式不对"); return; }
    if (password.length < 6) { err("密码至少 6 位"); return; }
    var btn = this; busy(btn, true);
    try {
      if (!isReg) {
        var lr = await rlApi("POST", "/auth/login", { email: email, password: password });
        var lj = await lr.json();
        if (!lr.ok) { err(_rlErrText(lj.error)); return; }
        done(lj); return;
      }
      /* 第一步只发验证码,不建号;资料暂存闭包,第二步连同验证码一起提交 */
      pendingReg = { email: email, password: password, display: $("rlNick").value.trim() || null };
      var r = await rlApi("POST", "/auth/register/start", { email: pendingReg.email, password: pendingReg.password });
      var j = await r.json();
      if (!r.ok) { pendingReg = null; err(_rlErrText(j.error)); return; }
      regStep = 2;
      render();
      $("rlRegHint").textContent = "验证码已发送至 " + pendingReg.email + ",10 分钟内有效。";
      $("rlRegCode").focus();
    } catch (e) { err("网络错误"); } finally { busy(btn, false); }
  };

  $("rlRegVerify").onclick = async function () {
    if (!pendingReg) { err("请先填写注册资料"); return; }
    var code = $("rlRegCode").value.trim();
    if (!/^\d{6}$/.test(code)) { err("请输入 6 位数字验证码"); return; }
    var btn = this; busy(btn, true);
    try {
      var r = await rlApi("POST", "/auth/register/verify", {
        email: pendingReg.email, password: pendingReg.password, display: pendingReg.display, code: code
      });
      var j = await r.json();
      if (!r.ok) { err(_rlErrText(j.error)); return; }
      pendingReg = null;
      done(j);
    } catch (e) { err("网络错误"); } finally { busy(btn, false); }
  };
  $("rlRegResend").onclick = async function () {
    if (!pendingReg) return;
    var btn = this; busy(btn, true);
    try {
      var r = await rlApi("POST", "/auth/register/start", { email: pendingReg.email, password: pendingReg.password });
      var j = await r.json();
      if (!r.ok) { err(_rlErrText(j.error)); return; }
      $("rlRegCode").value = "";
      $("rlRegHint").textContent = "验证码已重新发送至 " + pendingReg.email + ",10 分钟内有效。";
    } catch (e) { err("网络错误"); } finally { busy(btn, false); }
  };
  $("rlRegBack").onclick = function () { regStep = 1; render(); };

  $("rlSend").onclick = async function () {
    var email = $("rlCodeEmail").value.trim();
    var btn = this; busy(btn, true);
    try {
      var r = await rlApi("POST", "/auth/email/start", { email: email });
      var j = await r.json();
      if (!r.ok) { err(_rlErrText(j.error)); return; }
      $("rlCodeStep1").style.display = "none"; $("rlCodeStep2").style.display = "block";
    } catch (e) { err("网络错误"); } finally { busy(btn, false); }
  };
  $("rlVerify").onclick = async function () {
    var btn = this; busy(btn, true);
    try {
      var r = await rlApi("POST", "/auth/email/verify", { email: $("rlCodeEmail").value.trim(), code: $("rlCode").value.trim() });
      var j = await r.json();
      if (!r.ok) { err(_rlErrText(j.error)); return; }
      done(j);
    } catch (e) { err("网络错误"); } finally { busy(btn, false); }
  };
  render();
}
