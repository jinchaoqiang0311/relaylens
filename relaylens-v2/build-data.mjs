#!/usr/bin/env node
/**
 * RelayLens v2 — 前端数据裁剪脚本
 *
 * 从 relaylens-home/data/sites.json 与 details/*.json 抽取前端所需字段,
 * 生成 assets/data.js(window.RL_DATA),让静态页在 file:// 下也能直接打开。
 *
 * 用法: node relaylens-v2/build-data.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const dataDir = join(root, 'relaylens-home', 'data');
const sites = JSON.parse(readFileSync(join(dataDir, 'sites.json'), 'utf8'));

const DOMAINS = {
  aixoras: 'aixoras.com',
  aicost: 'www.aicost.me',
  memecode: 'memecode.de',
  uuapi: 'uuapi.io',
  fluxionai: 'sidrune.ai',
  hahacode: 'hahacode.com',
  uptoken: 'uptoken.top',
  heyroute: 'heyroute.ai',
  tokenshop: 'tokenshop.homes'
};

const pick = (o, keys) => {
  const out = {};
  for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k];
  return out;
};

const siteKeys = [
  'name', 'status', 'dataLayer', 'level', 'score', 'scoreComponents',
  'coverage', 'confidence', 'lowConfidence', 'tier', 'signal',
  'ttft', 'ttftMs', 'ttftWorkMs', 'ttftOffMs', 'ttftReasoningMs',
  'cache', 'inject', 'timeout', 'stream', 'tls', 'tlsVerdict',
  'context', 'contextVerdict', 'fp', 'fpDetail', 'price', 'priceV',
  'priceSrc', 'priceBase', 'priceBaseCur', 'priceGroup', 'priceModel',
  'priceCalib', 'priceCalibFactor', 'models', 'modelsAvailable', 'modelsTotal',
  'audit', 'promo', 'directions', 'measuredGroup', 'perf', 'commerce',
  'effRatio', 'effPrice', 'checks', 'avail'
];

const chanKeys = ['group', 'grpRatio', 'inP', 'outP', 'cacheP', 'head', 'effIn', 'effOut'];
const rowKeys = [
  'site', 'group', 'groupKind', 'inP', 'outP', 'cacheP', 'special', 'channels',
  'baseIn', 'baseOut', 'baseCr', 'grpRatio', 'calib', 'calibStatus',
  'calibDiffPct', 'cacheBill', 'matchPct', 'dev', 'cacheShare', 'inject',
  'ratio', 'effIn', 'effOut', 'effCr', 'src'
];

const compareTabs = (sites.compare?.tabs || []).map(t => ({
  key: t.key,
  name: t.name,
  family: t.family,
  official: t.official,
  officialCur: t.officialCur,
  rows: (t.rows || []).map(r => {
    const row = pick(r, rowKeys);
    if (r.special) row.special = pick(r.special, ['group', 'ratio', 'inP', 'outP', 'effIn', 'effOut']);
    if (Array.isArray(r.channels)) row.channels = r.channels.map(c => pick(c, chanKeys));
    return row;
  })
}));

const refKeys = [
  'name', 'display', 'category', 'domain', 'avail', 'availKind', 'checks',
  'modelCount', 'modelsTotal', 'modelsAvailable', 'probeLatencyMs',
  'probeHttpStatus', 'probeNote', 'price', 'priceV', 'priceModel',
  'priceSrc', 'priceAt', 'modelsPriced', 'na', 'unmeasured'
];

const details = {};
for (const s of sites.realSites || []) {
  const p = join(dataDir, 'details', `${s.name}.json`);
  if (!existsSync(p)) continue;
  const d = JSON.parse(readFileSync(p, 'utf8'));
  const dd = d.details?.[s.name] || {};
  details[s.name] = {
    score: dd.score, coverage: dd.coverage, confidence: dd.confidence,
    lowConfidence: dd.lowConfidence, promo: dd.promo, commerce: dd.commerce,
    cacheBars: dd.cacheBars, cacheDetail: dd.cacheDetail, audit: dd.audit,
    metrics: dd.metrics, roundsMeta: dd.roundsMeta, pricesMeta: dd.pricesMeta,
    rounds: Array.isArray(dd.rounds) ? dd.rounds.slice(0, 20) : [],
    evidence: Array.isArray(d.evidence) ? d.evidence.slice(0, 12) : []
  };
}

const out = {
  generatedAt: new Date().toISOString(),
  source: 'relaylens-home/data/sites.json',
  meta: sites.meta,
  evidenceTop: sites.evidence,
  compare: pick(sites.compare || {}, ['unit', 'fx', 'officialAnchor', 'note']),
  compareTabs,
  sites: (sites.realSites || []).map(s => {
    const t = pick(s, siteKeys);
    t.domain = DOMAINS[s.name] || null;
    return t;
  }),
  refs: (sites.referenceSites || []).map(r => pick(r, refKeys)),
  details
};

const outPath = join(here, 'assets', 'data.js');
writeFileSync(
  outPath,
  '/* 由 build-data.mjs 生成,勿手改。源: relaylens-home/data/sites.json */\n' +
  'window.RL_DATA = ' + JSON.stringify(out) + ';\n'
);
console.log(`wrote ${outPath}`);
console.log(`sites=${out.sites.length} refs=${out.refs.length} tabs=${compareTabs.length} details=${Object.keys(details).length}`);
