/**
 * 探针 E:专用短延迟测量(PF 数据源)
 * 为什么需要它:此前 PF 借用 billing 轮次的耗时,而 billing 含 4000 字长前缀请求,
 * 中位数 21s 被当成 TTFT → PF 恒为 0 分,是测量缺陷不是站点问题。
 *
 * 方法:SSE 流式请求 + 固定极短 prompt,测「首个内容 token 到达时间」= 真 TTFT。
 *      同一模型重复 N 次取中位数(P50),顺带产出超时率(此前未持久化的 D3 指标)。
 * 公平性:跨站比较必须用同一 --model(两站共有的模型,默认 gpt-5.5)。
 */
import type { SiteConfig } from "../../../shared/types.js";
import { getDb, nextBatchId, saveRaw, logEvent } from "../store.js";
import { modelCategory } from "../parsers/models.js";
import { cjkText } from "./tokenprobe.js";

const UA = "RelayLens-Probe/0.1";
const PERF_PROMPT = "只回复两个字:收到";
const PERF_MAX_TOKENS = 16;
const DEFAULT_TIMEOUT_MS = 30_000;
/** 伪流式判定最小输出量:答案短于 30 token 时首末 chunk 天然贴近,判不了真伪 */
const BUFFER_MIN_TOKENS = 30;
/** 流式真伪专项:一次长输出请求。短 prompt 答案只有 2 个字,单 chunk 交付是常态,
 *  「首末 chunk 间隔 <50ms」会把真流式站误判成伪流式(aixoras 实测 231 事件逐块到达仍被判 100% 伪流式)。
 *  只有让模型输出足够长(约 200 字),看内容是逐 token 下发还是攒齐一次性吐,才能分辨。 */
const STREAM_CHECK_MAX_TOKENS = 600;
const STREAM_CHECK_TIMEOUT_MS = 90_000;

/** 取该站 key 可见的模型 id 清单(延迟探针与指纹比对都要先知道对方有什么模型) */
export async function listModels(site: SiteConfig): Promise<string[]> {
  const key = site.key_env ? process.env[site.key_env] : undefined;
  if (!key) return [];
  let base = site.base_url.replace(/\/+$/, "");
  if (!/\/v\d+(\/|$)/.test(base)) base = `${base}/v1`;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15_000);
    const resp = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: ctrl.signal });
    clearTimeout(t);
    if (!resp.ok) return [];
    const j = (await resp.json()) as { data?: Array<{ id?: string }> };
    return (j.data ?? []).map(x => x.id).filter((x): x is string => !!x);
  } catch { return []; }
}
/**
 * 从站点可见模型里挑一个跑延迟探针的:优先便宜快的档(deepseek → flash/轻量 → 国产中档 → gpt/claude),都没有取第一个。
 * 先剔除非对话模型(图像/视频/语音/向量),否则会挑中 gpt-image-2 这种,测出来的"首字延迟"没有意义。
 */
export async function pickModel(site: SiteConfig): Promise<string | null> {
  const ids = await listModels(site);
  if (!ids.length) return null;
  const NOT_CHAT = /(image|video|t2v|i2v|dall|embed|whisper|tts|audio|speech|moderation|rerank|ocr|flux|sora|kling|jimeng)/i;
  const pool = ids.filter(id => !NOT_CHAT.test(id));
  const list = pool.length ? pool : ids;
  for (const re of [/deepseek/i, /flash|lite|mini|haiku|turbo/i, /glm|kimi|minimax/i, /gpt|claude|sonnet/i]) {
    const hit = list.find(id => re.test(id)); if (hit) return hit;
  }
  return list[0];
}

/** 挑一个**推理档**模型(与主采样模型不同站内另有推理系时才返回):
 *  分模型锚点校准的数据入口——普通/推理两类 TTFT 天然不同量级,混在一个锚点里互相污染。
 *  找不到时返回 null(该站没有推理档,主模型样本即代表)。 */
export async function pickReasoningModel(site: SiteConfig, exclude: string): Promise<string | null> {
  const ids = await listModels(site);
  const NOT_CHAT = /(image|video|t2v|i2v|dall|embed|whisper|tts|audio|speech|moderation|rerank|ocr|flux|sora|kling|jimeng)/i;
  const hit = ids
    .filter(id => !NOT_CHAT.test(id))
    .filter(id => modelCategory(id) === "reasoning")
    .filter(id => id !== exclude);
  return hit[0] ?? null;
}

/** 时段桶(按本地时区小时):9:00–17:59 = work(忙),其余 = off(闲)。
 *  双窗口采样(工作日 10:30 = work 桶;每天 22:30 = off 桶)落哪个桶由此判定;
 *  PF 悲观值口径(2026-10-10.1)依赖此函数,与 assemble 的分桶统计必须一致。 */
export function timeBucket(iso: string): "work" | "off" {
  const h = new Date(iso).getHours();
  return h >= 9 && h < 18 ? "work" : "off";
}

export interface PerfSample {
  seq: number; ok: boolean;
  ttftMs: number | null; totalMs: number | null;
  inTok: number | null; outTok: number | null;
  throughputTps: number | null;
  /** true = 首末 chunk 几乎同时到达(缓冲后一次性下发),对流式客户端等价于非流式 */
  buffered?: boolean;
  httpStatus: number | null; error?: string; failureType?: string;
}
export interface PerfResult {
  task: "perf"; site: string; model: string; batchId: string; startedAt: string; finishedAt: string;
  /** 模型延迟类别:normal=主采样(入 PF);reasoning=推理档加测(task=perf_reasoning,**不入 PF**,
   *  供分模型锚点校准——推理首 token 含思考调度,与普通模型混测互污染)。 */
  category?: "normal" | "reasoning";
  samples: PerfSample[];
  medianTtftMs: number | null;
  successRate: number | null; timeoutRate: number | null;
  medianThroughput: number | null;
  /** 伪流式样本占比%(仅统计输出≥30 token 的可判样本;无资格样本时为 null) */
  bufferedRate: number | null;
  /** 流式真伪专项(一次长输出请求)的结论,是 bufferedRate 之外更可靠的判定 */
  streamCheck: StreamCheckResult | null;
  /** 缓存命中率(同 prompt 重复请求,cached_tokens 占 prompt_tokens 的中位比例) */
  cacheHit?: CacheHitResult | null;
  iters: number; timeoutMs: number; notes: string[];
}

export interface StreamCheckTrial {
  prompt: string;
  chunks: number | null;
  spanMs: number | null;
  chars: number | null;
  verdict: "stream" | "buffered" | "unknown";
  error: string | null;
}
export interface StreamCheckResult {
  prompt: string;
  trials: number;
  streamed: number;
  bufferedTrials: number;
  /** 伪流式请求占比%(3 次中缓冲的次数),verdict=mixed 时对外展示 */
  bufferedPct: number | null;
  verdict: "stream" | "buffered" | "mixed" | "unknown";
  lastError: string | null;
}

/**
 * 缓存命中探针(2026-11-02,方案 A):测「同 prompt 重复请求时,prompt_tokens 里被标记为 cached 的占比」。
 * 方法:用固定长中文文本(≥触发缓存的 token 量)连发 N 次,每次解析 usage.prompt_tokens_details.cached_tokens。
 *   第 1 轮是冷请求(缓存尚未建立),自第 2 轮起若站点/上游支持 prompt 缓存,cached 会跳升到接近 prompt_tokens;
 *   命中率 = 第 2~N 轮 median(cached_i / prompt_i)。
 * 诚实边界:若响应体根本不含 cached_tokens 字段(站点/上游不支持或未启用 prompt 缓存)→ rate=null(前端显示「未测」,不臆测 0%);
 *   若每轮都返回恒定小值(部分站把 system 脚手架当 cached 计价),那不是跨请求命中,rate 也会如实偏低,不强行抹平。
 */
const CACHE_HIT_TRIALS = 6;   // 2026-11-03 由 4 提到 6:站点存在多路渠道时(注入/直连),少轮次中位数会在 0/78% 间跳
const CACHE_HIT_CHARS = 1000;
const CACHE_HIT_TIMEOUT_MS = 60_000;
const CACHE_HIT_SALT = 17; // 固定 salt → 固定文本 → 重复请求可命中同一份缓存

export interface CacheHitResult {
  /** 第2~N轮 median(cached/prompt),0~1;不支持缓存或全冷时为 null */
  rate: number | null;
  /** 响应是否含 cached_tokens 且至少一轮 >0(真有缓存语义) */
  supported: boolean;
  trials: number;
  promptTokens: number[];
  cachedTokens: number[];
  note: string;
}

function classify(e: unknown): string {
  const m = (e as Error).message ?? "";
  if (/abort|timeout|timed out/i.test(m)) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(m)) return "dns_error";
  if (/ECONNREFUSED|ECONNRESET|fetch failed|network/i.test(m)) return "conn_error";
  return "error";
}

/** 单次流式请求,返回真 TTFT(首个内容 chunk 到达时间) */
async function timedStreamOnce(base: string, key: string, model: string, timeoutMs: number): Promise<any> {
  const call = async (withStreamOptions: boolean) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const body: Record<string, unknown> = {
        model, messages: [{ role: "user", content: PERF_PROMPT }],
        max_tokens: PERF_MAX_TOKENS, stream: true, temperature: 0,
      };
      if (withStreamOptions) body.stream_options = { include_usage: true };
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST", signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${key}`, "User-Agent": UA },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const txt = await res.text().catch(() => "");
        return { hardFail: true, httpStatus: res.status, error: `HTTP ${res.status} ${txt.slice(0, 100)}`, retryable: res.status === 400 && /stream_options/i.test(txt) };
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "", ttft: number | null = null, usage: any = null, contentChunks = 0, doneAt: number | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const now = Date.now();
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") { if (doneAt === null) doneAt = now; continue; }
          try {
            const j = JSON.parse(payload);
            const delta = j?.choices?.[0]?.delta?.content;
            if (delta) { if (ttft === null) ttft = now - t0; contentChunks++; }
            if (j.usage) usage = j.usage;
          } catch { /* 非完整 JSON 片段忽略 */ }
        }
      }
      const totalMs = (doneAt ?? Date.now()) - t0;
      if (ttft === null) return { hardFail: true, httpStatus: res.status, error: "无内容 chunk(可能不支持流式或返回错误体)", retryable: true };
      const outTok = usage?.completion_tokens ?? contentChunks;
      const genMs = totalMs - ttft;
      // 伪流式判定:仅当输出足够长(≥30 token)时,「首 chunk 与末 chunk 几乎同时」才说明站点缓冲后一次性下发。
      // 短答案(2~3 token)单 chunk 交付是真流式的正常表现,不可判 → null,真伪由 streamCheck 专项说了算。
      const buffered = outTok >= BUFFER_MIN_TOKENS ? genMs < 50 : null;
      return {
        hardFail: false, httpStatus: res.status, ttftMs: ttft, totalMs, buffered,
        inTok: usage?.prompt_tokens ?? null, outTok,
        throughputTps: buffered ? null : Math.round(outTok / (genMs / 1000) * 10) / 10,
      };
    } catch (e) {
      return { hardFail: true, httpStatus: null, error: (e as Error).message, retryable: false, exception: true };
    } finally { clearTimeout(timer); }
  };

  let r = await call(true);
  if (r.retryable) r = await call(false);   // 部分站不支持 stream_options → 降级重试
  return r;
}

/** 流式真伪专项的长输出 prompt(每次取样轮换):实测同一站对不同措辞行为可能不同——
 *  aicost 对「写一篇…300字…」100% 整段缓冲,对「写一段…,直接开始正文」100% 真流式,
 *  单一 prompt 会把「混合行为」错报成纯真/纯假,故 3 次取样各用不同措辞与长度。 */
const STREAM_CHECK_PROMPTS = [
  "写一段大约200字的短文,介绍河流的成因,直接开始正文。",
  "写一篇大约300字的短文,介绍河流的成因。",
  "写一段大约400字的文字,介绍季风的形成,直接开始正文。",
];
/** 流式真伪专项:每次取样统计内容块数量与首末内容块时间跨度。
 *  判定标准:内容 ≥80 字时——
 *    contentChunks ≥10 且跨度 ≥800ms → stream(真流式,逐 token 下发)
 *    contentChunks ≤5 且跨度 <200ms → buffered(伪流式,攒齐一次性吐)
 *    其余 → unknown(不硬判) */
const STREAM_CHECK_TRIALS = 3;
async function streamCheckOnce(base: string, key: string, model: string, prompt: string): Promise<StreamCheckTrial> {
  const out: StreamCheckTrial = { prompt, chunks: null, spanMs: null, chars: null, verdict: "unknown", error: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), STREAM_CHECK_TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${key}`, "User-Agent": UA },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }], max_tokens: STREAM_CHECK_MAX_TOKENS, stream: true, temperature: 0 }),
    });
    if (!res.ok || !res.body) {
      out.error = `HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 100)}`;
      return out;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "", chunks = 0, chars = 0, firstC: number | null = null, lastC: number | null = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const now = Date.now();
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;
        try {
          const delta = (JSON.parse(payload))?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta) {
            chunks++; chars += delta.length;
            if (firstC === null) firstC = now - t0;
            lastC = now - t0;
          }
        } catch { /* 片段忽略 */ }
      }
    }
    const span = firstC !== null && lastC !== null ? lastC - firstC : null;
    out.chunks = chunks; out.chars = chars; out.spanMs = span;
    if (chars < 80) {
      out.error = `输出仅 ${chars} 字,不足以判定流式真伪`;
    } else if (chunks >= 10 && (span ?? 0) >= 800) {
      out.verdict = "stream";
    } else if (chunks <= 5 && (span ?? Infinity) < 200) {
      out.verdict = "buffered";
    }
    return out;
  } catch (e) {
    out.error = (e as Error).message;
    return out;
  } finally { clearTimeout(timer); }
}

/** 流式真伪专项:长输出请求跑 3 次,每次换 prompt。
 *  为什么换 prompt:aicost 实测对「写一篇…300字…」100% 整段缓冲、对「写一段…直接开始正文」100% 真流式,
 *  同一站对不同措辞行为不同,单一 prompt 会把「混合行为」错报成纯真或纯假。
 *  3 次全部一致才给 stream/buffered,交叉出现给 mixed。 */
async function streamCheck(base: string, key: string, model: string): Promise<StreamCheckResult> {
  const trials: StreamCheckTrial[] = [];
  for (let k = 0; k < STREAM_CHECK_TRIALS; k++) {
    const prompt = STREAM_CHECK_PROMPTS[k % STREAM_CHECK_PROMPTS.length];
    trials.push(await streamCheckOnce(base, key, model, prompt));
    if (k < STREAM_CHECK_TRIALS - 1) await new Promise(r => setTimeout(r, 1000));
  }
  const streamed = trials.filter(t => t.verdict === "stream").length;
  const bufferedN = trials.filter(t => t.verdict === "buffered").length;
  const known = streamed + bufferedN;
  const verdict: StreamCheckResult["verdict"] =
    known === 0 ? "unknown" : streamed > 0 && bufferedN > 0 ? "mixed" : streamed > 0 ? "stream" : "buffered";
  const lastErr = [...trials].reverse().find(t => t.error)?.error ?? null;
  return {
    prompt: "3 次取样·措辞各异(逐次 prompt 见 trials)", trials: trials.length, streamed, bufferedTrials: bufferedN,
    bufferedPct: known ? Math.round(bufferedN / known * 1000) / 10 : null,
    verdict, lastError: lastErr,
  };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** 单次缓存命中探测:固定长文本重复提问,看响应里被标记为 cached 的 prompt token 数 */
async function cacheHitOnce(base: string, key: string, model: string): Promise<{ prompt: number; cached: number; hasDetail: boolean } | null> {
  const text = cjkText(CACHE_HIT_CHARS, CACHE_HIT_SALT);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CACHE_HIT_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "User-Agent": UA },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: `请仅回复"收到"二字。资料：${text}` }],
        max_tokens: 8, stream: false,
        stream_options: { include_usage: true },
      }),
    });
    const body: any = await res.json().catch(() => ({}));
    const u = body?.usage ?? {};
    const prompt = typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
    const detail = u.prompt_tokens_details;
    const cached = typeof detail?.cached_tokens === "number" ? detail.cached_tokens
      : (typeof u.cached_tokens === "number" ? u.cached_tokens : 0);
    const hasDetail = !!(detail && typeof detail.cached_tokens === "number");
    return { prompt, cached, hasDetail };
  } catch { return null; }
  finally { clearTimeout(timer); }
}

/** 缓存命中率 = 第2~N轮 median(cached_i / prompt_i)。冷首轮剔除,只看"命中后"状态 */
export async function cacheHitProbe(base: string, key: string, model: string): Promise<CacheHitResult> {
  const out: CacheHitResult = { rate: null, supported: false, trials: CACHE_HIT_TRIALS, promptTokens: [], cachedTokens: [], note: "" };
  for (let i = 0; i < CACHE_HIT_TRIALS; i++) {
    const r = await cacheHitOnce(base, key, model);
    if (r) {
      out.promptTokens.push(r.prompt); out.cachedTokens.push(r.cached);
      if (r.hasDetail && r.cached > 0) out.supported = true;
    } else { out.promptTokens.push(0); out.cachedTokens.push(0); }
    if (i < CACHE_HIT_TRIALS - 1) await new Promise(r => setTimeout(r, 1200));
  }
  /* 口径(2026-11-03 修正):从「中位数」改为「token 加权」sum(cached)/sum(prompt)。
     起因:aixoras 的 gpt-5.6-sol 有注入渠道(5394 tok,缓存热)与直连渠道(1014 tok,缓存冷)两路,
     请求随机路由 → 4 轮中位会在 0% / 78% 之间跳,单值不可信。加权口径对渠道顺序不敏感,
     且天然按各渠道实际 token 占比加权(小渠道不会以一票否决中位)。
     同时检测多渠道(第2~N轮 prompt_tokens 去重 >1)并在 note 里如实披露,不把两路混成一个"站方能力"。 */
  let sumC = 0, sumP = 0;
  const promptSet = new Set<number>();
  for (let i = 1; i < out.promptTokens.length; i++) {
    const p = out.promptTokens[i];
    if (p > 0) { sumP += p; sumC += out.cachedTokens[i]; promptSet.add(p); }
  }
  if (sumP <= 0) { out.note = "缓存命中探测无可用轮次"; return out; }
  if (!out.supported) { out.note = "响应未返回 cached_tokens(站点/上游未启用 prompt 缓存)"; return out; }
  out.rate = sumC / sumP;
  const multi = promptSet.size > 1;
  out.note = `同 prompt 重复请求命中率 ${Math.round(out.rate! * 1000) / 10}%(第2~${out.promptTokens.length}轮,token 加权)`
    + (multi ? ` · 检测到 ${promptSet.size} 路渠道(prompt 长度不同),命中率因路由而异,此值为各渠道按 token 占比加权` : "");
  return out;
}

export async function runPerf(
  site: SiteConfig, model: string,
  opts: { iters?: number; timeoutMs?: number; category?: "normal" | "reasoning" } = {}
): Promise<PerfResult> {
  const iters = opts.iters ?? 8;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const category = opts.category ?? "normal";
  const notes: string[] = [];
  const key = site.key_env ? process.env[site.key_env] : undefined;
  let base = site.base_url.replace(/\/+$/, "");
  if (!/\/v\d+(\/|$)/.test(base)) base = `${base}/v1`;

  const result: PerfResult = {
    task: "perf", site: site.name, model, batchId: nextBatchId(),
    category,
    startedAt: new Date().toISOString(), finishedAt: "", samples: [],
    medianTtftMs: null, successRate: null, timeoutRate: null,
    medianThroughput: null, bufferedRate: null, streamCheck: null, iters, timeoutMs, notes,
  };
  if (!key) { notes.push("缺少 API key,无法测延迟"); result.finishedAt = new Date().toISOString(); return result; }
  /** 推理档只采 TTFT:流式真伪专项(3 次长输出)对推理模型又慢又贵,且 SR 有主模型批次覆盖 */
  if (category === "reasoning") notes.push("推理档加测:仅采 TTFT,不跑流式真伪专项;数据不入 PF,供分模型锚点校准");

  for (let i = 0; i < iters; i++) {
    const r = await timedStreamOnce(base, key, model, timeoutMs);
    if (r.hardFail) {
      const ftype = r.exception ? classify(r.error) : (r.httpStatus === null ? "conn_error" : "http_error");
      result.samples.push({ seq: i + 1, ok: false, ttftMs: null, totalMs: null, inTok: null, outTok: null, throughputTps: null, httpStatus: r.httpStatus, error: String(r.error).slice(0, 120), failureType: /abort|timeout/i.test(String(r.error)) ? "timeout" : ftype });
    } else {
      result.samples.push({ seq: i + 1, ok: true, ttftMs: r.ttftMs, totalMs: r.totalMs, inTok: r.inTok, outTok: r.outTok, throughputTps: r.throughputTps, buffered: !!r.buffered, httpStatus: r.httpStatus });
    }
    await new Promise(res => setTimeout(res, 1000));
  }

  const ok = result.samples.filter(s => s.ok);
  const ttfts = ok.map(s => s.ttftMs!).filter(Number.isFinite);
  const tps = ok.map(s => s.throughputTps!).filter(x => x && Number.isFinite(x));
  result.medianTtftMs = median(ttfts);
  result.medianThroughput = median(tps);
  // 伪流式率只统计「输出够长、可判真伪」的样本;短答案(2 字)一律不算
  const judgeable = ok.filter(s => s.buffered !== null && s.buffered !== undefined);
  const bufferedN = judgeable.filter(s => s.buffered).length;
  result.bufferedRate = judgeable.length ? Math.round(bufferedN / judgeable.length * 1000) / 10 : null;
  // 流式真伪专项:短循环判不了时由 3 次长输出请求给出结论(推理档加测跳过,见上)
  if (category === "reasoning") {
    result.finishedAt = new Date().toISOString();
    return result;
  }
  result.streamCheck = await streamCheck(base, key, model);
  // 缓存命中:同 prompt 重复请求,cached_tokens 占 prompt_tokens 的比例(仅主模型批次测;推理档加测跳过)
  if (category !== "reasoning") {
    result.cacheHit = await cacheHitProbe(base, key, model);
    if (result.cacheHit?.note) notes.push(result.cacheHit.note);
  }
  const sc = result.streamCheck;
  if (sc.verdict === "stream") notes.push(`流式真伪专项(${sc.trials} 次):全部真流式`);
  else if (sc.verdict === "buffered") notes.push(`流式真伪专项(${sc.trials} 次):全部伪流式(整段缓冲后一次性下发)`);
  else if (sc.verdict === "mixed") notes.push(`流式真伪专项(${sc.trials} 次):混合——${sc.bufferedTrials} 次伪流式 / ${sc.streamed} 次真流式,疑似多渠道路由`);
  else notes.push(`流式真伪专项:${sc.trials} 次均不可判(${sc.lastError ?? "样本不足"})`);
  result.successRate = result.samples.length ? Math.round(ok.length / result.samples.length * 1000) / 10 : null;
  const timeouts = result.samples.filter(s => !s.ok && s.failureType === "timeout").length;
  result.timeoutRate = result.samples.length ? Math.round(timeouts / result.samples.length * 1000) / 10 : null;
  if (ok.length < 3) notes.push(`有效样本仅 ${ok.length} 个,中位数不稳定`);
  result.finishedAt = new Date().toISOString();
  return result;
}

export function persistPerf(res: PerfResult): void {
  /** 推理档批次用独立 task 名落库:所有 task='perf' 的既有查询(PF/超时率/流式真伪)天然免疫,
   *  推理档更慢的 TTFT 不会污染主评分;数据经 task='perf_reasoning' 单独取用(锚点校准素材)。 */
  const task = res.category === "reasoning" ? "perf_reasoning" : "perf";
  const batch = { batchId: res.batchId, site: res.site, task: task as any, startedAt: res.startedAt, ok: (res.successRate ?? 0) >= 50, result: res };
  const rawPath = saveRaw(batch as any);
  const d = getDb();
  d.prepare(`INSERT INTO batches(id, site, task, started_at, ok, raw_path, summary) VALUES(?,?,?,?,?,?,?)`)
    .run(res.batchId, res.site, task, res.startedAt, batch.ok ? 1 : 0, rawPath,
      JSON.stringify({ perf: true, category: res.category ?? "normal", model: res.model, medianTtftMs: res.medianTtftMs, successRate: res.successRate, timeoutRate: res.timeoutRate, medianThroughput: res.medianThroughput, bufferedRate: res.bufferedRate, streamVerdict: res.streamCheck?.verdict ?? null, streamCheck: res.streamCheck, cacheHit: res.cacheHit ?? null, iters: res.iters }));
  const ins = d.prepare(`INSERT OR REPLACE INTO rounds(batch_id, seq, model, in_tok, cached_tok, out_tok, should_cost, actual_cost, ttft_ms) VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const s of res.samples) ins.run(res.batchId, s.seq, res.model, s.inTok, null, s.outTok, null, null, s.ttftMs);
  if ((res.timeoutRate ?? 0) > 20) logEvent(res.site, "high_timeout_rate", { batchId: res.batchId, timeoutRate: res.timeoutRate, model: res.model });
}
