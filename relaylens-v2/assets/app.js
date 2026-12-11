/* RelayLens v2 · 静态前端渲染层
   依赖 assets/data.js(window.RL_DATA),无框架、无构建。 */
(() => {
  const D = window.RL_DATA;
  if (!D) { console.error('RL_DATA missing'); return; }

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fx = D.meta?.fx?.usdCny || 7.1;
  const scenes = D.meta?.scenes || {};
  const sceneKeys = Object.keys(scenes);
  const metricLabels = D.meta?.metricLabels || {};
  const details = D.details || {};
  const siteMap = Object.fromEntries((D.sites || []).map(s => [s.name, s]));
  const refs = D.refs || [];
  const updated = (D.meta?.updated || '').slice(0, 16).replace('T', ' ');

  const arrow = `<svg class="arrow" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h9M8.5 4l4 4-4 4" stroke="currentColor" stroke-width="1.2"/></svg>`;
  const chevron = `<svg class="chev" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.1"/></svg>`;
  const mark = (cls = '') => `<span class="dot ${cls}"></span>`;

  const num = (n) => n == null ? '—' : Number(n).toLocaleString('en-US');
  const money = (n) => {
    if (n == null || !Number.isFinite(Number(n))) return '—';
    const v = Number(n);
    const digits = Math.abs(v) < 1 ? 3 : Math.abs(v) < 10 ? 2 : Math.abs(v) < 100 ? 1 : 0;
    return Number(v.toFixed(digits)).toLocaleString('en-US', { maximumFractionDigits: digits });
  };
  const pct = (n, digits = 2) => n == null ? '—' : `${Number(n).toFixed(digits)}%`;
  const shortDate = (iso) => iso ? String(iso).slice(0, 10) : '—';
  const sceneLabel = (k) => scenes[k]?.label || k;
  const kindLabel = (k) => ({ default: '默认组', median: '中位组', key: '号池组', special: '特价组' }[k] || k || '—');
  const cacheLabel = (v) => ({ honest: '按缓存读计费', unknown: '未验证', none: '不计缓存' }[v] || (v || '未测'));
  const streamLabel = (v) => ({ stream: '真流式', buffered: '疑似缓冲', none: '未测' }[v] || (v || '未测'));
  const statusLabel = (s) => s?.status === 'r' ? '实测在册' : '监测中';
  const levelLabel = (v) => ({ billing: '实扣对账', health: '健康监测', price: '价格监测' }[v] || v || '—');

  const scoreOf = (s, scene) => s?.score?.[scene] ?? null;
  const compOf = (s, scene) => s?.scoreComponents?.[scene] || {};

  /* ---------- 入场 ---------- */
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
  }, { threshold: .08 }) : null;
  const watchReveals = (root = document) => $$('.reveal', root).forEach(el => io ? io.observe(el) : el.classList.add('in'));

  /* ---------- 顶部快照日期 ---------- */
  const snapEl = $('#snap-date');
  if (snapEl) snapEl.textContent = updated ? `数据 ${updated.slice(0, 10)}` : '数据快照';

  /* ---------- 首页 ---------- */
  const animateNum = (el, target, suffix = '') => {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !Number.isFinite(target)) { el.textContent = num(target) + suffix; return; }
    const start = performance.now(), dur = 1100;
    const step = (t) => {
      const p = Math.min(1, (t - start) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      el.textContent = num(Math.round(target * e)) + suffix;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  function initStats() {
    const band = $('#stats-band');
    if (!band) return;
    const st = D.meta?.stats || {};
    const items = [
      { n: st.sitesRegistered, label: '在册站点', sub: `${st.referenceCount ?? 3} 个官方参照 · 持续监测` },
      { n: st.reconcileVerified, label: '逐笔核验', sub: `${num(st.reconcileMismatched)} 笔不符 · 金额可对` },
      { n: st.priceLineItems, label: '价格条目', sub: `${num(st.distinctModels)} 个模型 · 每站公示价` },
      { n: st.batchesTotal, label: '探测批次', sub: `自 ${st.since || '—'} 起 · 可回溯归档` }
    ];
    band.innerHTML = items.map((it, i) => `
      <div class="stat">
        <div class="stat-label">${esc(it.label)}</div>
        <div class="stat-num" data-target="${it.n ?? 0}">0</div>
        <div class="stat-sub">${esc(it.sub)}</div>
      </div>`).join('');
    const obs = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (!en.isIntersecting) return;
        $$('.stat-num', band).forEach(el => animateNum(el, Number(el.dataset.target)));
        obs.disconnect();
      });
    }, { threshold: .4 });
    obs.observe(band);
  }

  function initEvidence() {
    const card = $('#evidence-card');
    if (!card) return;
    const ev = D.evidenceTop;
    if (!ev || !ev.rows?.length) { card.innerHTML = '<div class="empty">暂无证据样本</div>'; return; }
    const rows = ev.rows.slice(0, 3);
    const first = rows[0];
    const diff = Math.max(...rows.map(r => Math.abs(r.diffPct || 0)));
    card.innerHTML = `
      <div class="ev-head">
        <span class="ev-label">Billing Recon / 逐笔对账</span>
        <span class="ev-live"><i></i>LIVE EVIDENCE</span>
      </div>
      <div class="ev-hero">
        <div>
          <div class="ev-big">${diff.toFixed(2)}<small>%</small></div>
          <div class="ev-big-label">最近批次 · 最大单笔偏差</div>
        </div>
        <div class="ev-note"><b>${num(ev.matched)} / ${num(ev.total)}</b> 笔匹配<br>站点 ${esc(ev.site)} · ${esc(first.mode || 'billing')}</div>
      </div>
      <dl class="ev-rows">
        ${rows.map(r => `
          <div class="ev-row"><dt>${esc(r.model)}</dt><dd>${num(r.inTok)} / ${num(r.cacheTok)} / ${num(r.outTok)} tok</dd></div>
          <div class="ev-row"><dt>应扣 · 实扣额度</dt><dd class="ok">${money(r.expectedQuota)} = ${money(r.actualQuota)}</dd></div>
          <div class="ev-row"><dt>单笔差额</dt><dd class="ok">${Number(r.diffPct || 0).toFixed(2)}%</dd></div>
        `).join('')}
      </dl>
      <div class="ev-foot">
        <span class="batch">${esc(ev.batchId)}</span>
        <a class="ev-link" href="site.html?site=${encodeURIComponent(ev.site)}">回查站点档案 ${arrow}</a>
      </div>
      <span class="stamp">VERIFIED</span>`;
  }

  function initTicker() {
    const track = $('#ticker-track');
    if (!track) return;
    const items = [];
    items.push(`数据快照 <b>${updated.slice(0, 10)}</b> · 权重 v${esc(D.meta?.weightsVersion || '—')}`);
    items.push(`汇率 <b>1 USD = ¥${fx}</b> · 锚点 OpenRouter`);
    (D.sites || []).slice(0, 6).forEach(s => {
      const t = s.ttft != null ? `TTFT <b>${Number(s.ttft).toFixed(1)}s</b>` : 'TTFT <b>未测</b>';
      const m = s.audit?.matchPct != null ? `对账 <b class="${s.audit.matchPct >= 99 ? 'up' : 'down'}">${pct(s.audit.matchPct)}</b>` : '对账 <b>未测</b>';
      items.push(`${esc(s.name)} · ${t} · ${m}`);
    });
    items.push(`逐笔核验 <b>${num(D.meta?.stats?.reconcileVerified)}</b> 笔 · 不符 <b class="up">${num(D.meta?.stats?.reconcileMismatched)}</b> 笔`);
    const strip = items.map(t => `<span class="tick"><i></i>${t}</span>`).join('');
    track.innerHTML = strip + strip;
  }

  /* ---------- 榜单 ---------- */
  const homeState = { scene: 'all', open: null };

  function rankedSites(scene) {
    const scored = [], unscored = [];
    for (const s of D.sites || []) {
      (scoreOf(s, scene) == null ? unscored : scored).push(s);
    }
    scored.sort((a, b) => scoreOf(b, scene) - scoreOf(a, scene));
    unscored.sort((a, b) => a.name.localeCompare(b.name));
    return [...scored, ...unscored];
  }

  function auditCell(s) {
    const m = s.audit?.matchPct;
    if (m == null) return `<span class="chip ghost">未对账</span>`;
    const cls = m >= 99 ? 'good' : m >= 95 ? 'warn' : 'bad';
    return `<span class="chip ${cls}">${pct(m)}</span><div class="site-domain">核验 ${num(s.audit.verified)} 笔</div>`;
  }

  function rankingRow(s, idx, scene) {
    const score = scoreOf(s, scene);
    const comp = compOf(s, scene);
    const ma = comp.MA?.value;
    const ttft = s.ttft != null ? `${Number(s.ttft).toFixed(1)}s` : '—';
    const price = s.price && s.priceV != null ? `¥${money(s.priceV)}<small>/M</small>` : '<span class="faint">未声明</span>';
    const priceGroup = s.measuredGroup?.group || s.priceGroup || '';
    const scoreCell = score == null
      ? `<span class="null-chip">监测中</span><div class="site-domain">覆盖率 ${Math.round((s.coverage?.[scene] ?? 0) * 100)}%</div>`
      : `<div class="score-num">${score}<small>/100</small></div><div class="meter ${score >= 80 ? 'good' : score >= 60 ? 'mid' : 'low'}"><i style="--w:${score}%"></i></div>`;
    return `
      <tr class="main-row" data-site="${esc(s.name)}" aria-expanded="false">
        <td class="rank${score != null && idx === 0 ? ' top' : ''}">${score == null ? '—' : String(idx + 1).padStart(2, '0')}</td>
        <td class="site-cell">
          <span class="site-name">${mark(s.status === 'r' ? 'live' : '')}${esc(s.name)}</span>
          <div class="site-domain">${esc(s.domain || '')}</div>
        </td>
        <td class="score-cell">${scoreCell}</td>
        <td>${auditCell(s)}</td>
        <td><span class="metric-sm">${ma == null ? '—' : Number(ma).toFixed(1)}<small>${ma == null ? '' : '指纹'}</small></span></td>
        <td><span class="metric-sm">${ttft}<small>${s.ttft != null ? '首字' : ''}</small></span></td>
        <td class="price-cell"><div class="price">${price}</div><div class="price-group">${esc(priceGroup || '主口径')}</div></td>
        <td class="evidence-cell">
          <div class="mono">${s.audit?.lastAt ? shortDate(s.audit.lastAt) : '—'}</div>
          <div class="sub">${s.level === 'billing' ? '实扣对账' : levelLabel(s.level)}</div>
        </td>
        <td class="row-end">${chevron}</td>
      </tr>`;
  }

  function detailRow(s, scene) {
    const comp = compOf(s, scene);
    const weights = scenes[scene]?.weights || {};
    const order = Object.keys(weights).filter(k => metricLabels[k]);
    const bar = (v) => {
      if (v == null) return `<div class="comp-bar miss"><i style="width:0"></i></div><div class="miss-tag">未测</div>`;
      return `<div class="comp-bar"><i style="width:${Math.max(0, Math.min(100, v))}%"></i></div><div class="val">${Number(v).toFixed(1)}</div>`;
    };
    const signals = (s.signal || []).map(x => `
      <div class="sig-line"><span>${esc(x.label)}</span><b class="${x.ok ? 'ok' : 'miss'}">${num(x.n)} / ${num(x.need)}</b></div>`).join('');
    const note = details[s.name]?.audit?.note || s.audit?.note || '暂无对账说明。';
    const noteShort = note.length > 150 ? note.slice(0, 150) + '…' : note;
    const cover = s.coverage?.[scene];
    return `
      <tr class="detail-row"><td colspan="9">
        <div class="detail-inner">
          <div>
            <h4>评分构成 · ${esc(sceneLabel(scene))}</h4>
            ${order.map(k => `
              <div class="comp-row">
                <span class="name">${esc(metricLabels[k] || k)} · ${weights[k]}%</span>
                ${bar(comp[k]?.value ?? null)}
              </div>`).join('')}
            <div class="site-domain" style="margin-top:12px">覆盖率 ${cover == null ? '—' : Math.round(cover * 100) + '%'} · 置信度 ${s.confidence?.[scene] == null ? '—' : Math.round(s.confidence[scene] * 100) + '%'}</div>
          </div>
          <div>
            <h4>证据链 · Signal</h4>
            ${signals || '<div class="faint">暂无信号</div>'}
            <div class="site-domain" style="margin-top:10px">未测指标重归一化，不记零分</div>
          </div>
          <div>
            <h4>对账摘录</h4>
            <div class="detail-note">${esc(noteShort)}</div>
            <div class="detail-actions">
              <a href="site.html?site=${encodeURIComponent(s.name)}">站点档案 →</a>
              <a href="method.html#batch">批次与回溯 →</a>
            </div>
          </div>
        </div>
      </td></tr>`;
  }

  function renderRanking() {
    const tbody = $('#ranking-body');
    if (!tbody) return;
    const scene = homeState.scene;
    const list = rankedSites(scene);
    let scoredIdx = 0;
    tbody.innerHTML = list.map(s => {
      const isScored = scoreOf(s, scene) != null;
      const html = rankingRow(s, isScored ? scoredIdx : 0, scene);
      if (isScored) scoredIdx++;
      return html;
    }).join('');
    homeState.open = null;
    const count = $('#ranking-count');
    if (count) count.innerHTML = `共 <b>${list.filter(s => scoreOf(s, scene) != null).length}</b> 家出分 · <b>${list.filter(s => scoreOf(s, scene) == null).length}</b> 家监测中`;
  }

  function bindRanking() {
    $$('#scene-tabs button').forEach(btn => {
      btn.addEventListener('click', () => {
        homeState.scene = btn.dataset.scene;
        $$('#scene-tabs button').forEach(b => b.setAttribute('aria-selected', String(b === btn)));
        renderRanking();
      });
    });
    const tbody = $('#ranking-body');
    if (!tbody) return;
    tbody.addEventListener('click', (e) => {
      if (e.target.closest('a')) return;
      const tr = e.target.closest('tr.main-row');
      if (!tr) return;
      toggleDetail(tr, tbody);
    });
  }

  function toggleDetail(tr, tbody) {
    const name = tr.dataset.site;
    const next = tr.nextElementSibling;
    const isOpen = tr.getAttribute('aria-expanded') === 'true';
    $$('tr.main-row[aria-expanded="true"]', tbody).forEach(r => {
      r.setAttribute('aria-expanded', 'false');
      if (r.nextElementSibling?.classList.contains('detail-row')) r.nextElementSibling.remove();
    });
    if (isOpen) { homeState.open = null; return; }
    const s = siteMap[name];
    if (!s) return;
    tr.setAttribute('aria-expanded', 'true');
    tr.insertAdjacentHTML('afterend', detailRow(s, homeState.scene));
    homeState.open = name;
  }

  function spreadStats(tab) {
    const prices = (tab.rows || []).filter(r => r.effOut != null && r.effOut > 0);
    if (!prices.length) return { prices: [], min: 0, max: 0, mult: 0 };
    const vals = prices.map(r => r.effOut);
    const min = Math.min(...vals), max = Math.max(...vals);
    return { prices, min, max, mult: min > 0 ? max / min : 0 };
  }

  const spreadState = { key: null };

  function renderSpread() {
    const wrap = $('#spread-rows');
    const chips = $('#spread-chips');
    if (!wrap || !chips) return;
    const tabs = (D.compareTabs || []).map(t => ({ ...t, st: spreadStats(t) })).filter(t => t.st.prices.length >= 2);
    if (!tabs.length) { wrap.innerHTML = '<div class="empty">暂无可比价格</div>'; return; }
    if (!spreadState.key) {
      const sol = tabs.find(t => t.key === 'gpt-5-6-sol');
      spreadState.key = sol ? sol.key : tabs[0].key;
    }
    const top = [...tabs].sort((a, b) => b.st.mult - a.st.mult).slice(0, 6);
    if (!top.some(t => t.key === spreadState.key)) top.push(tabs.find(t => t.key === spreadState.key));
    chips.innerHTML = top.map(t => `<button class="model-chip" data-key="${esc(t.key)}" aria-selected="${t.key === spreadState.key}">${esc(t.name)}</button>`).join('');
    const tab = tabs.find(t => t.key === spreadState.key) || tabs[0];
    const { prices, max, mult } = tab.st;
    const anchor = tab.official?.out == null ? null : (tab.officialCur === 'CNY' ? tab.official.out : tab.official.out * fx);
    const domain = (max * 1.06) || 1;
    const anchorOver = anchor != null && anchor > domain;
    const anchorPct = anchor == null || anchorOver ? null : anchor / domain * 100;
    const sorted = [...prices].sort((a, b) => a.effOut - b.effOut);
    const total = $('#spread-mult');
    if (total) total.innerHTML = `同模型最高 / 最低 = <b>${mult.toFixed(1)}×</b>`;
    wrap.innerHTML = sorted.map((r, i) => {
      const w = Math.max(2, Math.min(100, r.effOut / domain * 100));
      return `
        <div class="spread-row">
          <div class="spread-site">${esc(r.site)}<span class="grp">${esc(r.group || '')}</span></div>
          <div class="track">
            <span class="bar ${i === 0 ? 'best' : ''}" style="width:${w}%"></span>
            ${anchorPct == null ? '' : `<span class="anchor" style="left:${anchorPct}%"></span>`}
          </div>
          <div class="spread-price">¥${money(r.effOut)}<small>/M 输出</small></div>
        </div>`;
    }).join('') + `<div class="spread-note">主口径：默认组优先，无默认组取中位组 · 特价组并列展示、标注组名，不作主价 · 官方锚输出 ¥${money(anchor)}/M${tab.officialCur === 'USD' ? ` ≈ $${money(tab.official?.out)}` : ''}${anchorOver ? ' · 高于图内全部报价' : ' · 竖线 = 官方锚'}</div>`;
    chips.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
      spreadState.key = btn.dataset.key;
      renderSpread();
    }));
  }

  function initHome() {
    initStats();
    initEvidence();
    initTicker();
    bindRanking();
    renderRanking();
    renderSpread();
    watchReveals();
  }

  /* ---------- 比价页 ---------- */
  const cmpState = { key: null, sort: 'out', open: null };

  function cmpTab(key) {
    return (D.compareTabs || []).find(t => t.key === key) || D.compareTabs?.[0];
  }

  function anchorCny(tab) {
    const out = tab.official?.out;
    if (out == null) return null;
    return tab.officialCur === 'CNY' ? out : out * fx;
  }

  function renderModelList() {
    const list = $('#model-list');
    if (!list) return;
    const groups = [];
    for (const t of D.compareTabs || []) {
      let g = groups.find(x => x.family === t.family);
      if (!g) groups.push(g = { family: t.family, items: [] });
      g.items.push(t);
    }
    list.innerHTML = groups.map(g => `
      <div class="model-group">${esc(g.family || 'MODELS')}</div>
      ${g.items.map(t => `
        <button class="model-item" data-key="${esc(t.key)}" aria-selected="${t.key === cmpState.key}">
          <span>${esc(t.name)}</span><span class="cnt">${t.rows?.length ?? 0} 站</span>
        </button>`).join('')}`).join('');
    list.querySelectorAll('.model-item').forEach(btn => btn.addEventListener('click', () => {
      cmpState.key = btn.dataset.key;
      cmpState.open = null;
      renderModelList();
      renderCompare();
      try { history.replaceState(null, '', `compare.html?model=${encodeURIComponent(cmpState.key)}`); } catch (_) {}
    }));
  }

  function sortedRows(tab) {
    const rows = [...(tab.rows || [])];
    const score = r => {
      if (cmpState.sort === 'in') return r.effIn ?? Infinity;
      if (cmpState.sort === 'match') return r.matchPct == null ? Infinity : -r.matchPct;
      return r.effOut ?? Infinity;
    };
    return rows.sort((a, b) => score(a) - score(b) || String(a.site).localeCompare(String(b.site)));
  }

  function relOfficial(row, tab) {
    const anchor = anchorCny(tab);
    if (anchor == null || row.effOut == null) return null;
    return row.effOut / anchor * 100;
  }

  function renderCompare() {
    const tab = cmpTab(cmpState.key);
    if (!tab) return;
    const anchor = $('#anchor-bar');
    const body = $('#compare-body');
    if (!anchor || !body) return;
    const cur = tab.officialCur === 'CNY' ? '¥' : '$';
    anchor.innerHTML = `
      <div>
        <div class="anchor-name">${esc(tab.name)}</div>
        <div class="anchor-fam">${esc(tab.family || 'MODEL')} · 官方锚 OpenRouter</div>
      </div>
      <div class="anchor-kpi"><div class="k">官方输入</div><div class="v">${cur}${money(tab.official?.in)}<small>/M</small></div></div>
      <div class="anchor-kpi"><div class="k">官方输出</div><div class="v">${cur}${money(tab.official?.out)}<small>/M</small></div></div>
      <div class="anchor-kpi"><div class="k">缓存读</div><div class="v">${cur}${money(tab.official?.cr)}<small>/M</small></div></div>`;
    const rows = sortedRows(tab);
    const anchorCnyVal = anchorCny(tab);
    const note = $('#compare-note');
    if (note) note.innerHTML = `${rows.length} 家站点 · 官方锚约 <b style="color:var(--copper)">¥${money(anchorCnyVal)}/M</b> 输出 · 汇率 ${fx}`;
    body.innerHTML = rows.map((r, i) => {
      const rel = relOfficial(r, tab);
      const eff = r.effOut == null ? '<span class="null-chip">未声明比例</span>'
        : `<div class="eff-price">¥${money(r.effOut)}<small>/M 出</small></div><div class="site-domain">入 ¥${money(r.effIn)}</div>`;
      const relHtml = rel == null ? '<span class="chip ghost">—</span>'
        : `<span class="chip ${rel <= 100 ? 'good' : 'bad'}" title="到手价 ÷ 官方锚价">${rel.toFixed(0)}% 锚</span>`;
      const match = r.matchPct == null ? '<span class="chip ghost">未对账</span>'
        : `<span class="chip ${r.matchPct >= 99 ? 'good' : r.matchPct >= 95 ? 'warn' : 'bad'}">${pct(r.matchPct)}</span>`;
      const chanCount = r.channels?.length ?? 0;
      const specialChip = r.special ? `<span class="chip copper">特价 ${esc(r.special.group)}</span>` : '';
      const verify = r.ratio == null && r.src !== 'CNY'
        ? `<div class="verify-strip"><span class="vlabel">以输出价验算</span><span class="fact">公示价 <b>$${money(r.outP)}</b>/M</span><span class="op">×</span><span class="fact">充值比例 <b>未声明</b></span><span class="op">→</span><span class="fact miss">不给人民币价</span></div>`
        : r.src === 'CNY'
          ? `<div class="verify-strip"><span class="vlabel">以输出价验算</span><span class="fact">页面直标 <b>¥${money(r.outP)}</b>/M</span><span class="op">·</span><span class="fact">人民币计价，不乘充值比例</span><span class="op">→</span><span class="fact result">到手价 <b>¥${money(r.effOut)}</b>/M</span></div>`
          : `<div class="verify-strip"><span class="vlabel">以输出价验算</span><span class="fact">基准价 <b>$${money(r.baseOut)}</b>/M</span><span class="op">×</span><span class="fact">组倍率 <b>×${money(r.grpRatio)}</b></span><span class="op">=</span><span class="fact">公示价 <b>$${money(r.outP)}</b>/M</span><span class="op">×</span><span class="fact">充值比例 <b>¥${money(r.ratio)}</b></span><span class="op">=</span><span class="fact result">到手价 <b>¥${money(r.effOut)}</b>/M</span></div>`;
      return `
        <tr class="main-row" data-row="${i}" aria-expanded="false">
          <td class="site-cell"><span class="site-name">${mark()}<a href="site.html?site=${encodeURIComponent(r.site)}" style="color:inherit">${esc(r.site)}</a></span></td>
          <td><div class="grpname" title="${esc(r.group || '')}">${esc(r.group || '未测组')}</div><div class="grpkind">${esc(kindLabel(r.groupKind))}</div></td>
          <td class="price-cell">
            <div class="price">${r.src === 'CNY' ? '¥' : '$'}${money(r.inP)} / ${r.src === 'CNY' ? '¥' : '$'}${money(r.outP)}</div>
            <div class="price-group">公示价 · ${r.src === 'CNY' ? '人民币' : '美元额度'} /M</div>
          </td>
          <td><span class="metric-sm">×${money(r.grpRatio)}</span><div class="site-domain">${esc(kindLabel(r.groupKind))}</div></td>
          <td>${eff}</td>
          <td>${relHtml}${specialChip ? `<div class="site-domain" style="margin-top:6px">${specialChip}</div>` : ''}</td>
          <td><span class="chip ${r.cacheBill === 'honest' ? 'good' : 'ghost'}">${esc(cacheLabel(r.cacheBill))}</span></td>
          <td>${match}</td>
          <td><span class="metric-sm">${chanCount}<small>渠道</small></span></td>
          <td class="row-end">${chevron}</td>
        </tr>
        <tr class="detail-row" hidden><td colspan="10">
          <div class="detail-inner compare-detail">
            <div>
              <h4>全部渠道 · 明文倍率</h4>
              <div class="channel-row channel-head">
                <div class="g">分组</div><div class="num">倍率</div><div class="num">公示价 入/出</div><div class="num">到手价 入/出</div>
              </div>
              ${(r.channels || []).map(c => `
                <div class="channel-row">
                  <div class="g"><span title="${esc(c.group)}">${esc(c.group)}</span>${c.head ? '<b class="head-tag">主口径</b>' : ''}</div>
                  <div class="num">×${money(c.grpRatio)}</div>
                  <div class="num">${r.src === 'CNY' ? '¥' : '$'}${money(c.inP)} / ${r.src === 'CNY' ? '¥' : '$'}${money(c.outP)}</div>
                  <div class="num">${c.effIn == null ? '—' : '¥' + money(c.effIn)} / ${c.effOut == null ? '—' : '¥' + money(c.effOut)}</div>
                </div>`).join('') || '<div class="faint">无渠道数据</div>'}
              ${r.special ? `<div class="special-note">另有特价组「${esc(r.special.group)}」×${money(r.special.ratio)}：入 $${money(r.special.inP)} / 出 $${money(r.special.outP)}。仅并列展示，<b>不作主价</b>。</div>` : ''}
            </div>
            <div>
              <h4>计费证据</h4>
              <div class="sig-line"><span>对账匹配</span><b class="${r.matchPct == null ? 'miss' : 'ok'}">${r.matchPct == null ? '未测' : pct(r.matchPct)}</b></div>
              <div class="sig-line"><span>缓存计费</span><b>${esc(cacheLabel(r.cacheBill))}</b></div>
              <div class="sig-line"><span>注入前缀</span><b>${r.inject == null ? '未测' : num(r.inject) + ' tok'}</b></div>
              <div class="sig-line"><span>缓存占比</span><b>${r.cacheShare == null ? '未测' : pct(r.cacheShare, 1)}</b></div>
            </div>
            <div>
              <h4>口径</h4>
              <div class="detail-note">到手价 = 站方额度价 × 组倍率 × 充值比例（若站方直接公示人民币价则以页面价为准）。<br><br>官方锚参考输出 ¥${money(anchorCnyVal)}/M；本行为其 ${rel == null ? '—' : rel.toFixed(1) + '%'}。</div>
              <div class="detail-actions"><a href="site.html?site=${encodeURIComponent(r.site)}">查看站点档案 →</a></div>
            </div>
            ${verify}
          </div>
        </td></tr>`;
    }).join('') || '<tr><td colspan="10"><div class="empty">该模型暂无站点行</div></td></tr>';

    body.querySelectorAll('tr.main-row').forEach(tr => {
      tr.addEventListener('click', (e) => {
        if (e.target.closest('a')) return;
        const detail = tr.nextElementSibling;
        const open = tr.getAttribute('aria-expanded') === 'true';
        body.querySelectorAll('tr.main-row[aria-expanded="true"]').forEach(x => {
          x.setAttribute('aria-expanded', 'false');
          if (x.nextElementSibling?.classList.contains('detail-row')) x.nextElementSibling.hidden = true;
        });
        if (!open) { tr.setAttribute('aria-expanded', 'true'); detail.hidden = false; }
      });
    });
  }

  function initCompare() {
    const params = new URLSearchParams(location.search);
    const key = params.get('model');
    const valid = (D.compareTabs || []).some(t => t.key === key);
    cmpState.key = valid ? key : (D.compareTabs?.[0]?.key ?? null);
    $$('#cmp-sort button').forEach(btn => {
      btn.addEventListener('click', () => {
        cmpState.sort = btn.dataset.sort;
        $$('#cmp-sort button').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        renderCompare();
      });
    });
    renderModelList();
    renderCompare();
    watchReveals();
  }

  /* ---------- 站点页 ---------- */
  const siteState = { name: null, scene: 'all' };

  function renderSite() {
    const s = siteMap[siteState.name];
    const root = $('#site-root');
    if (!s || !root) return;
    const scene = siteState.scene;
    const score = scoreOf(s, scene);
    const comp = compOf(s, scene);
    const weights = scenes[scene]?.weights || {};
    const order = Object.keys(weights).filter(k => metricLabels[k]);
    const d = details[s.name] || {};
    const audit = d.audit || s.audit || {};
    const perf = s.perf || {};
    const commerce = s.commerce || d.commerce || null;
    const tls = s.tls || {};
    const rounds = d.rounds || [];
    const evidence = d.evidence || [];
    const info = s.tlsVerdict || {};
    const note = audit.note || '暂无对账说明。';

    document.title = `${s.name} · 站点档案 — RelayLens`;
    root.innerHTML = `
      <div class="crumb"><a href="index.html">首页</a><i></i><a href="index.html#ranking">榜单</a><i></i><span>${esc(s.name)}</span></div>
      <div class="site-hero">
        <div>
          <div class="site-title"><h1>${esc(s.name)}</h1><span class="site-domain">${esc(s.domain || '')}</span></div>
          <div class="site-sub">
            <span class="chip ghost">${esc(s.dataLayer || '—')} 数据层</span>
            <span class="chip ${s.level === 'billing' ? 'good' : 'ghost'}">${esc(levelLabel(s.level))}</span>
            <span class="chip ${s.status === 'r' ? 'copper' : 'ghost'}">${esc(statusLabel(s))}</span>
            ${s.fpDetail ? `<span class="chip ${s.fpDetail.verdict === 'pass' ? 'good' : 'bad'}">指纹 ${esc(s.fpDetail.verdict || '—')} · ${Number(s.fpDetail.similarity).toFixed(1)}</span>` : ''}
          </div>
        </div>
        <div class="score-hero">
          <div class="k">${esc(sceneLabel(scene))}评分 / 100</div>
          <div class="big">${score == null ? '—' : score}<small>${score == null ? '' : '/100'}</small></div>
          <div class="sub">${score == null ? '覆盖率不足，不出分' : `覆盖率 ${Math.round((s.coverage?.[scene] ?? 0) * 100)}% · 置信度 ${Math.round((s.confidence?.[scene] ?? 0) * 100)}%`}</div>
        </div>
      </div>
      <div class="dash">
        <div class="panel span-4">
          <h3>评分构成 <span>${esc(sceneLabel(scene))} · 权重 v${esc(D.meta?.weightsVersion || '')}</span></h3>
          <div class="panel-body">
            <div class="scene-tabs-sm" id="site-scene-tabs">
              <div class="tabs">
                ${sceneKeys.map(k => `<button data-scene="${k}" aria-selected="${k === scene}">${esc(sceneLabel(k))}</button>`).join('')}
              </div>
            </div>
            <div style="margin-top:16px">
              ${order.map(k => {
                const v = comp[k]?.value ?? null;
                return `<div class="comp-row-lg">
                  <span class="n">${esc(metricLabels[k] || k)}</span>
                  <span class="bar ${v == null ? 'miss' : ''}"><i style="width:${v == null ? 0 : Math.max(0, Math.min(100, v))}%"></i></span>
                  <span class="x ${v == null ? 'miss' : ''}">${v == null ? '未测' : Number(v).toFixed(1)}</span>
                </div>`;
              }).join('')}
            </div>
            <div class="site-domain" style="margin-top:14px">权重来自 shared/weights.json · 未测指标重归一化</div>
          </div>
        </div>
        <div class="panel span-4">
          <h3>计费对账 <span>${audit.matchPct == null ? '未测' : '逐笔'}</span></h3>
          <div class="panel-body">
            <div class="big-num" style="color:${audit.matchPct == null ? 'var(--faint)' : audit.matchPct >= 99 ? 'var(--good)' : audit.matchPct >= 95 ? 'var(--warn)' : 'var(--bad)'}">${audit.matchPct == null ? '—' : pct(audit.matchPct)}<small>匹配率</small></div>
            <dl class="kv" style="margin-top:14px">
              <dt>核验笔数</dt><dd>${num(audit.verified)}</dd>
              <dt>注入前缀 token</dt><dd>${num(audit.inject)}</dd>
              <dt>最近对账</dt><dd>${shortDate(audit.lastAt)}</dd>
              <dt>偏差口径</dt><dd>${audit.consistency ?? '逐笔'}</dd>
            </dl>
            <details class="audit-quote" style="margin-top:12px">
              <summary>展开对账说明</summary>
              <div class="text">${esc(note)}</div>
            </details>
          </div>
        </div>
        <div class="panel span-4">
          <h3>证据链 <span>${s.level === 'billing' ? '实扣' : '监测'}</span></h3>
          <div class="panel-body">
            ${(s.signal || []).map(x => `<div class="sig-line"><span>${esc(x.label)}</span><b class="${x.ok ? 'ok' : 'miss'}">${num(x.n)} / ${num(x.need)}</b></div>`).join('') || '<div class="faint">暂无信号</div>'}
            <dl class="kv" style="margin-top:12px">
              <dt>覆盖率 · 综合</dt><dd>${s.coverage?.all == null ? '—' : Math.round(s.coverage.all * 100) + '%'}</dd>
              <dt>置信度 · 综合</dt><dd>${s.confidence?.all == null ? '—' : Math.round(s.confidence.all * 100) + '%'}</dd>
              <dt>低置信标记</dt><dd class="${s.lowConfidence?.all ? '' : 'na'}">${s.lowConfidence?.all ? '是' : '否'}</dd>
              <dt>采集来源</dt><dd title="${esc(d.pricesMeta?.src || '')}">${d.pricesMeta?.src ? '探针价格快照' : '—'}</dd>
            </dl>
          </div>
        </div>

        <div class="panel span-4">
          <h3>性能与流式 <span>${esc(perf.model || '—')}</span></h3>
          <div class="panel-body">
            <div class="big-num">${s.ttftMs == null ? '—' : (s.ttftMs / 1000).toFixed(2)}<small>s 首字</small></div>
            <dl class="kv" style="margin-top:14px">
              <dt>成功率</dt><dd>${pct(perf.successRate, 1)}</dd>
              <dt>超时率</dt><dd>${pct(perf.timeoutRate, 1)}</dd>
              <dt>流式判定</dt><dd>${esc(streamLabel(perf.streamVerdict))}</dd>
              <dt>缓存命中</dt><dd>${s.cache == null ? '未测' : pct(s.cache, 1)}</dd>
              <dt>采样</dt><dd>${num(perf.iters)} 次 · ${shortDate(perf.at)}</dd>
            </dl>
          </div>
        </div>
        <div class="panel span-4">
          <h3>商务条款 <span>站方声明</span></h3>
          <div class="panel-body">
            ${commerce ? `
              <dl class="kv">
                <dt>充值比例</dt><dd>${esc(commerce.ratio || '未声明')}</dd>
                <dt>支付方式</dt><dd>${esc(commerce.pay || '未声明')}</dd>
                <dt>起充金额</dt><dd>${esc(commerce.minTopUp || '未声明')}</dd>
                <dt>发票</dt><dd class="${commerce.invoice ? '' : 'na'}">${esc(commerce.invoice || '未声明')}</dd>
                <dt>退款</dt><dd class="${commerce.refund ? '' : 'na'}">${esc(commerce.refund || '未声明')}</dd>
                <dt>信息来源</dt><dd>${esc(commerce.src || '—')} · ${shortDate(commerce.at)}</dd>
              </dl>` : '<div class="empty">未采集商务条款</div>'}
            <div class="site-domain" style="margin-top:10px">比例未声明 → 不给人民币价，不用汇率猜</div>
          </div>
        </div>
        <div class="panel span-4">
          <h3>证书与域名 <span>${esc(info.level || '—')}</span></h3>
          <div class="panel-body">
            <div class="big-num">${tls.daysLeft == null ? '—' : tls.daysLeft}<small>天剩余</small></div>
            <dl class="kv" style="margin-top:14px">
              <dt>域名</dt><dd>${esc(tls.host || s.domain || '—')}</dd>
              <dt>签发者</dt><dd>${esc(tls.issuer || '—')}</dd>
              <dt>协议</dt><dd>${esc(tls.protocol || '—')}</dd>
              <dt>链验证</dt><dd>${tls.chainValid === true ? '通过' : tls.chainValid === false ? '失败' : '—'}</dd>
              <dt>到期</dt><dd>${shortDate(tls.notAfter)}</dd>
            </dl>
            <div class="site-domain" style="margin-top:10px">${esc(info.label || '证书未测')}</div>
          </div>
        </div>

        <div class="panel span-7">
          <h3>逐笔流水 <span>${esc(d.roundsMeta?.src || '消费日志')}</span></h3>
          <div class="panel-body">
            <div class="table-scroll">
              <table class="rounds-table">
                <thead><tr><th>#</th><th>模型</th><th>输入</th><th>缓存</th><th>输出</th><th>应扣</th><th>实扣</th><th>结论</th></tr></thead>
                <tbody>
                  ${rounds.length ? rounds.map(r => `
                    <tr>
                      <td class="mono faint">${r.r}</td>
                      <td>${esc(r.model)}</td>
                      <td class="mono">${num(r.in)}</td>
                      <td class="mono">${num(r.cached)}</td>
                      <td class="mono">${num(r.out)}</td>
                      <td class="mono">${esc(r.should)}</td>
                      <td class="mono">${esc(r.actual)}</td>
                      <td class="${r.ok ? 'ok' : 'bad'}">${r.ok ? '一致' : '偏差'}</td>
                    </tr>`).join('') : '<tr><td colspan="8"><div class="empty">暂无逐笔流水</div></td></tr>'}
                </tbody>
              </table>
            </div>
            <div class="site-domain" style="margin-top:10px">${esc(d.roundsMeta?.pricing || '')} · 拉取 ${shortDate(d.roundsMeta?.pulledAt)}</div>
          </div>
        </div>
        <div class="panel span-5">
          <h3>价格与模型 <span>${esc(s.priceGroup || '主口径')}</span></h3>
          <div class="panel-body">
            <div class="big-num">${s.price ? esc(s.price) : '—'}<small>公示价</small></div>
            <dl class="kv" style="margin-top:14px">
              <dt>价格模型</dt><dd>${esc(s.priceModel || '—')}</dd>
              <dt>站方公示基准</dt><dd>${s.priceBase == null ? '—' : (s.priceBaseCur === 'USD' ? '$' : '¥') + money(s.priceBase)}</dd>
              <dt>实测分组</dt><dd>${esc(s.measuredGroup?.group || '—')}${s.measuredGroup?.ratio != null ? ` · ×${money(s.measuredGroup.ratio)}` : ''}</dd>
              <dt>实扣校准</dt><dd>${esc(s.priceCalib || 'page')}</dd>
              <dt>模型覆盖</dt><dd>${num(s.modelsAvailable)} / ${num(s.modelsTotal)}</dd>
            </dl>
            <div class="site-sub" style="margin-top:14px">
              ${(s.models || []).map(m => `<span class="chip ghost">${esc(m)}</span>`).join('')}
            </div>
            ${evidence.length ? `<div class="special-note" style="margin-top:14px">另有 ${evidence.length} 行原始证据归档，可按批次号回溯。</div>` : ''}
          </div>
        </div>
      </div>
      <div class="site-nav">
        <a href="index.html#ranking"><span class="k">Back</span>返回榜单</a>
        <a href="compare.html"><span class="k">Next</span>在比价台查看 ${esc(s.name)} ${arrow}</a>
      </div>`;
    $('#site-scene-tabs')?.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        siteState.scene = btn.dataset.scene;
        renderSite();
      });
    });
  }

  function initSite() {
    const params = new URLSearchParams(location.search);
    const name = params.get('site');
    siteState.name = siteMap[name] ? name : (D.sites?.find(s => s.score?.all != null)?.name || D.sites?.[0]?.name);
    if (!siteState.name) return;
    renderSite();
    watchReveals();
  }

  /* ---------- 方法页 ---------- */
  function initMethod() {
    const tbody = $('#weights-body');
    if (tbody) {
      const metricOrder = ['BH', 'MA', 'ST', 'PF', 'SR', 'EP'];
      tbody.innerHTML = sceneKeys.map(k => {
        const w = scenes[k].weights || {};
        const sum = Object.values(w).reduce((a, b) => a + b, 0);
        return `<tr>
          <td class="metric-name">${esc(scenes[k].label || k)}</td>
          ${metricOrder.map(m => `<td class="mono">${w[m] != null ? w[m] + '%' : '<span class="faint">—</span>'}</td>`).join('')}
          <td class="mono">${sum}%</td>
        </tr>`;
      }).join('');
    }
    const meta = $('#method-meta');
    if (meta) meta.innerHTML = `数据更新 <b>${updated}</b> · 权重版本 <b>v${esc(D.meta?.weightsVersion || '—')}</b> · 汇率 <b>1 USD = ¥${fx}</b>（${esc(D.meta?.fx?.asOf || '—')}）· 许可 <b>${esc(D.meta?.license || '—')}</b>`;
    const meta2 = $('#method-meta-2');
    if (meta2) meta2.innerHTML = `数据更新 <b>${updated}</b> · 权重版本 <b>v${esc(D.meta?.weightsVersion || '—')}</b> · 来源 <b>${esc(D.meta?.source || 'relaylens-probe')}</b> · 许可 <b>${esc(D.meta?.license || '—')}</b>`;
    const mstat = $('#method-stats');
    if (mstat) {
      const st = D.meta?.stats || {};
      mstat.innerHTML = `至今累计 <b>${num(st.batchesTotal)}</b> 个探测批次、<b>${num(st.reconcileVerified)}</b> 笔逐笔核验、<b>${num(st.priceLineItems)}</b> 条价格记录。最近一次数据快照 ${updated}。`;
    }
    watchReveals();
  }

  /* ---------- 背景色切换 ---------- */
  function initTheme() {
    const root = document.documentElement;
    const btn = $('[data-theme-toggle]');
    const meta = $('meta[name="theme-color"]');
    const sync = () => {
      const light = root.dataset.theme === 'light';
      if (btn) {
        const next = light ? '深色' : '浅色';
        btn.setAttribute('aria-label', `切换为${next}背景`);
        btn.setAttribute('title', `切换为${next}背景`);
      }
      if (meta) meta.setAttribute('content', light ? '#f4f2ea' : '#0a0c0b');
    };
    sync();
    if (!btn) return;
    btn.addEventListener('click', () => {
      const light = root.dataset.theme === 'light';
      if (light) delete root.dataset.theme;
      else root.dataset.theme = 'light';
      try { localStorage.setItem('rl-theme', light ? 'dark' : 'light'); } catch (e) {}
      sync();
    });
  }

  /* ---------- 启动 ---------- */
  initTheme();
  const page = document.body.dataset.page;
  if (page === 'home') initHome();
  else if (page === 'compare') initCompare();
  else if (page === 'site') initSite();
  else if (page === 'method') initMethod();

  // 通用:年份
  $$('[data-year]').forEach(el => el.textContent = new Date().getFullYear());
})();
