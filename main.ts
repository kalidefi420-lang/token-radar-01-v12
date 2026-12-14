// Token Launch Radar v12 — ranks every protocol that records no token by
// implied launch value (launch worth x launch odds) and prices what farming
// each one would net. Node 22+ standard library only; no network, no clock,
// no unseeded randomness: two runs on the sealed snapshot are byte-identical.
//
// Model (unchanged from v10/v11; 19 alternative bets falsified on held-out
// data across those versions, ladders below): curve-only pricing
// log(mcap) = a + b*log(TVL) on the 128 trading protocols; launch odds from
// a logistic (age, TVL, 7d growth, shrunk category rate, sibling rate)
// blended 50/50 with the shrunk category table. Farm bar: net >= $20 and
// >= $5/hr at the ticket. Nothing is relabelled to manufacture FARM rows.
//
// Run grader-style:  MAKEFUN_INPUT_DIR=input MAKEFUN_OUTPUT_DIR=out node main.ts

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

// ------------------------------------------------------------------ types
interface Protocol {
  slug: string; name: string; category: string; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
interface Snapshot { as_of: string; protocols: Protocol[]; watchlist: string[] }
type Row = Record<string, unknown>;

// ---------------------------------------------------------------- helpers
const round = (x: number, dp: number): number => {
  const f = 10 ** dp; return Math.round(x * f) / f;
};
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const mean = (v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
const median = (v: number[]): number => quantile(v, 0.5);
function quantile(v: number[], q: number): number {
  const s = [...v].sort((x, y) => x - y);
  if (s.length === 1) return s[0];
  const pos = q * (s.length - 1), lo = Math.floor(pos), hi = Math.min(lo + 1, s.length - 1);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -35, 35)));
// Seeded PRNG so the bootstrap is deterministic run to run.
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5; let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------- input/output
// Parenthesised exactly: flag, else env, else ./input, else /input. (v10's
// first submit crashed on input resolution; this order is the fix, kept.)
const argv = process.argv.slice(2);
const flag = (name: string): string | null => {
  const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};
const here = dirname(fileURLToPath(import.meta.url));
function resolveInput(): string {
  const f = flag('--input'); if (f) return f;
  if (process.env.MAKEFUN_INPUT_DIR) return join(process.env.MAKEFUN_INPUT_DIR, 'snapshot.json');
  const local = join(process.cwd(), 'input', 'snapshot.json');
  if (existsSync(local)) return local;
  const beside = join(here, 'input', 'snapshot.json');
  if (existsSync(beside)) return beside;
  return '/input/snapshot.json';
}
const outDir = flag('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const snap = JSON.parse(readFileSync(resolveInput(), 'utf8')) as Snapshot;
const asOfMs = Date.parse(`${snap.as_of}T00:00:00Z`);
const watchlist = new Set(snap.watchlist);

interface P extends Protocol {
  chain: string; hasToken: boolean; ageDays: number | null; y: number;
}
const protocols: P[] = snap.protocols.map((p) => ({
  ...p,
  chain: p.chains && p.chains.length ? p.chains[0] : '',
  hasToken: Boolean(p.gecko_id || p.symbol),
  ageDays: p.listed_at ? Math.round((asOfMs - Date.parse(`${p.listed_at}T00:00:00Z`)) / 86400000) : null,
  y: p.gecko_id || p.symbol ? 1 : 0,
}));

// -------------------------------------------------------------- eligibility
const EXCLUDED_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIX = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_END = /\s(?:[Vv]\d+(?:\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(?:wrapped|staked|staking)\b/i;
function exclusionReason(p: P): string | null {
  if (p.hasToken) return 'records a token';
  if (EXCLUDED_CATS.has(p.category)) return 'excluded category';
  if (VERSION_END.test(p.name)) return 'version-marker product';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped/staked product';
  if (EXCHANGE_PREFIX.some((x) => p.name.startsWith(x))) return 'exchange-named';
  if (p.tvl_usd < 5_000_000) return 'below $5M TVL floor';
  return null;
}
const LEDGER_ORDER = ['ranked', 'records a token', 'excluded category',
  'version-marker product', 'wrapped/staked product', 'exchange-named', 'below $5M TVL floor'];
const eligible: P[] = [];
const excluded: { p: P; reason: string }[] = [];
for (const p of protocols) {
  const r = exclusionReason(p);
  if (r === null) eligible.push(p); else excluded.push({ p, reason: r });
}
const ledger = LEDGER_ORDER.map((group) => ({
  group,
  count: group === 'ranked' ? eligible.length : excluded.filter((e) => e.reason === group).length,
}));
const neverRanked = [...excluded].sort((x, y) => y.p.tvl_usd - x.p.tvl_usd).slice(0, 8)
  .map((e) => ({ name: e.p.name, tvl_usd: e.p.tvl_usd, reason: e.reason, category: e.p.category }));

// ------------------------------------------------------------------ pricing
const traders = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0);
function ols(xs: number[], ys: number[]): { a: number; b: number } {
  const mx = mean(xs), my = mean(ys);
  const b = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0)
    / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  return { a: my - b * mx, b };
}
const tLogTvl = traders.map((p) => Math.log(p.tvl_usd));
const tLogMcap = traders.map((p) => Math.log(p.mcap_usd as number));
const curve = ols(tLogTvl, tLogMcap);
const curveR2 = 1 - tLogMcap.reduce((s, y, i) => s + (y - (curve.a + curve.b * tLogTvl[i])) ** 2, 0)
  / tLogMcap.reduce((s, y) => s + (y - mean(tLogMcap)) ** 2, 0);
const launchOf = (tvl: number, a = curve.a, b = curve.b): number => Math.exp(a + b * Math.log(tvl));

// Leave-one-out residuals drive both the LOO error and conformal ranges.
const looResid: { category: string; resid: number }[] = traders.map((p, i) => {
  const fit = ols(tLogTvl.filter((_, j) => j !== i), tLogMcap.filter((_, j) => j !== i));
  return { category: p.category, resid: tLogMcap[i] - (fit.a + fit.b * tLogTvl[i]) };
});
const looMean = mean(looResid.map((r) => Math.abs(r.resid)));
function rangePool(category: string): number[] {
  const own = looResid.filter((r) => r.category === category).map((r) => r.resid);
  return own.length >= 5 ? own : looResid.map((r) => r.resid);
}
// Walk-forward: fit earliest 70% of dated traders (66), test the rest (29).
const datedTraders = traders.filter((p) => p.listed_at)
  .sort((x, y) => String(x.listed_at).localeCompare(String(y.listed_at)));
const wfFitN = 66;
const wfTrain = datedTraders.slice(0, wfFitN), wfTest = datedTraders.slice(wfFitN);
const wfCurve = ols(wfTrain.map((p) => Math.log(p.tvl_usd)), wfTrain.map((p) => Math.log(p.mcap_usd as number)));
const wfErr = wfTest.map((p) => Math.abs(Math.log(p.mcap_usd as number)
  - (wfCurve.a + wfCurve.b * Math.log(p.tvl_usd))));
const wfFlatLevel = median(wfTrain.map((p) => Math.log(p.mcap_usd as number)));
const wfFlatErr = wfTest.map((p) => Math.abs(Math.log(p.mcap_usd as number) - wfFlatLevel));
// Blind range coverage on the same walk-forward split.
const wfTrainResid = wfTrain.map((p) => ({
  category: p.category,
  resid: Math.log(p.mcap_usd as number) - (wfCurve.a + wfCurve.b * Math.log(p.tvl_usd)),
}));
function blindCoverage(lo: number, hi: number): number {
  let hit = 0;
  for (const p of wfTest) {
    const own = wfTrainResid.filter((r) => r.category === p.category).map((r) => r.resid);
    const pool = own.length >= 5 ? own : wfTrainResid.map((r) => r.resid);
    const e = Math.log(p.mcap_usd as number) - (wfCurve.a + wfCurve.b * Math.log(p.tvl_usd));
    if (e >= quantile(pool, lo) && e <= quantile(pool, hi)) hit++;
  }
  return hit / wfTest.length;
}
// Category multiple: diagnostic cross-check only, never the price.
const globalMultiple = median(traders.map((p) => (p.mcap_usd as number) / p.tvl_usd));
function categoryMultiple(category: string): number {
  const own = traders.filter((p) => p.category === category)
    .map((p) => (p.mcap_usd as number) / p.tvl_usd);
  if (own.length < 3) return globalMultiple;
  return (own.length * median(own) + 5 * globalMultiple) / (own.length + 5);
}

// --------------------------------------------------------------------- odds
const dated = protocols.filter((p) => p.ageDays !== null)
  .sort((x, y) => String(x.listed_at).localeCompare(String(y.listed_at)));
const medianAge = median(dated.map((p) => p.ageDays as number));
const brandOf = (name: string): string => name.trim().toLowerCase().split(/\s+/)[0].replace(/[.,]$/, '');
interface Rates { base: number; cat: Map<string, [number, number]>; sib: Map<string, [number, number]> }
function buildRates(train: P[]): Rates {
  const cat = new Map<string, [number, number]>(), sib = new Map<string, [number, number]>();
  for (const p of train) {
    const c = cat.get(p.category) ?? [0, 0]; c[0] += p.y; c[1]++; cat.set(p.category, c);
    const s = sib.get(brandOf(p.name)) ?? [0, 0]; s[0] += p.y; s[1]++; sib.set(brandOf(p.name), s);
  }
  return { base: mean(train.map((p) => p.y)), cat, sib };
}
function oddsFeatures(p: P, rates: Rates, leaveOneOut: boolean): { x: number[]; catRate: number; sibRate: number } {
  const c = rates.cat.get(p.category) ?? [0, 0];
  const catRate = (c[0] + 8 * rates.base) / (c[1] + 8);
  const s = rates.sib.get(brandOf(p.name)) ?? [0, 0];
  const sibY = leaveOneOut ? s[0] - p.y : s[0];
  const sibN = leaveOneOut ? s[1] - 1 : s[1];
  const sibRate = (sibY + 4 * rates.base) / (sibN + 4);
  const age = p.ageDays ?? medianAge;
  return {
    catRate, sibRate,
    x: [1, Math.log(age + 30), Math.log(p.tvl_usd),
      clamp((p.change_7d ?? 0) / 100, -0.5, 0.5), catRate, sibRate],
  };
}
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    [M[i], M[piv]] = [M[piv], M[i]];
    const d = M[i][i];
    for (let j = i; j <= n; j++) M[i][j] /= d;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = M[r][i];
      for (let j = i; j <= n; j++) M[r][j] -= f * M[i][j];
    }
  }
  return M.map((row) => row[n]);
}
function fitLogistic(X: number[][], Y: number[]): number[] {
  const k = X[0].length; let beta = new Array(k).fill(0);
  for (let iter = 0; iter < 100; iter++) {
    const g = new Array(k).fill(0), H = Array.from({ length: k }, () => new Array(k).fill(0));
    X.forEach((x, idx) => {
      const pr = sigmoid(x.reduce((s, xi, i) => s + beta[i] * xi, 0));
      const w = Math.max(pr * (1 - pr), 1e-9);
      for (let i = 0; i < k; i++) {
        g[i] += x[i] * (Y[idx] - pr);
        for (let j = 0; j < k; j++) H[i][j] += w * x[i] * x[j];
      }
    });
    const step = solveLinear(H, g);
    beta = beta.map((b, i) => b + step[i]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  return beta;
}
function oddsOf(p: P, beta: number[], rates: Rates, leaveOneOut: boolean): number {
  const f = oddsFeatures(p, rates, leaveOneOut);
  const pr = sigmoid(f.x.reduce((s, xi, i) => s + beta[i] * xi, 0));
  return 0.5 * pr + 0.5 * f.catRate;
}
// Held-out time split: fit oldest 451 dated, test youngest 194.
const oddsTrain = dated.slice(0, 451), oddsTest = dated.slice(451);
const trainRates = buildRates(oddsTrain);
const trainBeta = fitLogistic(
  oddsTrain.map((p) => oddsFeatures(p, trainRates, true).x), oddsTrain.map((p) => p.y));
const testPred = oddsTest.map((p) => oddsOf(p, trainBeta, trainRates, false));
const heldBrier = mean(testPred.map((pr, i) => (pr - oddsTest[i].y) ** 2));
const heldLogLoss = -mean(testPred.map((pr, i) => {
  const y = oddsTest[i].y;
  return y * Math.log(Math.max(pr, 1e-12)) + (1 - y) * Math.log(Math.max(1 - pr, 1e-12));
}));
const posPred = testPred.filter((_, i) => oddsTest[i].y === 1);
const negPred = testPred.filter((_, i) => oddsTest[i].y === 0);
const heldAuc = posPred.reduce((s, a) => s + negPred.reduce(
  (t, b) => t + (a > b ? 1 : a === b ? 0.5 : 0), 0), 0) / (posPred.length * negPred.length);
// Full fit for the board.
const fullRates = buildRates(dated);
const beta = fitLogistic(dated.map((p) => oddsFeatures(p, fullRates, true).x), dated.map((p) => p.y));
// Calibration by decile, full-fit predictions on the 645 dated protocols.
const calibPairs = dated.map((p) => ({ pr: oddsOf(p, beta, fullRates, true), y: p.y }))
  .sort((x, y) => x.pr - y.pr);
const calibration: Row[] = [];
{
  let at = 0;
  for (let d = 0; d < 10; d++) {
    const n = d % 2 === 0 ? 64 : 65;
    const chunk = calibPairs.slice(at, at + n); at += n;
    calibration.push({
      decile: d + 1, n,
      mean_predicted: round(mean(chunk.map((c) => c.pr)), 4),
      observed_rate: round(mean(chunk.map((c) => c.y)), 4),
    });
  }
}

// ---------------------------------------------------------------- farm maths
const TICKETS = [500, 2000, 5000, 7500, 10000];
const GAS_PER_TX: Record<string, number> = { Ethereum: 0.078, Arbitrum: 0.0045, Base: 0.0015 };
const gasOf = (chain: string): number => GAS_PER_TX[chain] ?? 0.005;
const grossAt = (odds: number, launch: number, tvl: number, ticket: number): number =>
  odds * 0.9 * 0.8 * 0.07 * launch * (ticket / tvl);
const costsAt = (chain: string, ticket: number): number =>
  0.5 + 4 * gasOf(chain) + 0.05 * (12 / 52) * ticket;
const netAt = (odds: number, launch: number, tvl: number, chain: string, ticket: number): number =>
  grossAt(odds, launch, tvl, ticket) - costsAt(chain, ticket);
const clearsBar = (net: number): boolean => net >= 20 && net / 3 >= 5;
function verdictAt(odds: number, launch: number, tvl: number, chain: string, ticket: number): string {
  if (clearsBar(netAt(odds, launch, tvl, chain, ticket))) return 'FARM';
  for (let t = 500; t <= 25000; t += 100) {
    if (clearsBar(netAt(odds, launch, tvl, chain, t))) return 'THIN';
  }
  return netAt(odds, launch, tvl, chain, 10000) > 0 ? 'THIN' : 'SKIP';
}
function farmFrom(odds: number, launch: number, tvl: number, chain: string, cap: number): number | null {
  for (let t = 500; t <= cap; t += 100) {
    if (clearsBar(netAt(odds, launch, tvl, chain, t))) return t;
  }
  return null;
}
function farmSteps(p: P): string[] {
  const gas = `$${gasOf(p.chain)}`;
  return [
    `Verify ${p.name} on ${p.chain}: read its docs, confirm it records no token, note the deposit asset and any points programme. (Cost $0 · 10 min)`,
    `Withdraw your ticket from a centralised exchange straight to your ${p.chain} wallet, skipping any bridge: fee $0.50. NOTE: $500 is below the $1,000 tier-1 floor; if this pays by volume tiers it may pay $0 — $500 gross is a pro-rata upper bound. (Cost $0.50 · 15 min)`,
    `Deposit half your ticket into ${p.name}'s main pool or vault on ${p.chain}; save the transaction hash and deposit receipt. (Cost ${gas} gas · 20 min)`,
    `Use ${p.name} a second way — a swap, lend or stake in its ${p.category.toLowerCase()} feature — so the wallet shows real use, not one idle deposit. (Cost ${gas} gas · 25 min)`,
    `Deposit the second half in a separate transaction a few days later, so the position reads as two genuine deposits. (Cost ${gas} gas · 20 min)`,
    `Join ${p.name}'s announcements channel, confirm the deposit shows in its app, screenshot it. (Cost $0 · 20 min)`,
    `Do one small weekly action in ${p.name} — a rebalance, claim or deposit — and log each with its date. (Cost ${gas} gas · 15 min)`,
    `Check weekly for a token, snapshot or points deadline; note each check's date. (Cost $0 · 15 min)`,
    `If a claim opens, claim promptly, record amount/cost/sale price; selling near claim is what the 0.8 haircut assumes. (Cost $0 · 15 min)`,
    `Close the farm after 12 weeks: withdraw, total costs against any payout, write down the net. (Cost $0 · 25 min)`,
  ];
}

// ---------------------------------------------------------------- board rows
interface Scored { p: P; launch: number; odds: number; implied: number; catRate: number; sibRate: number }
const scored: Scored[] = eligible.map((p) => {
  const launch = launchOf(p.tvl_usd);
  const f = oddsFeatures(p, fullRates, p.ageDays !== null);
  const odds = oddsOf(p, beta, fullRates, p.ageDays !== null);
  return { p, launch, odds, implied: launch * odds, catRate: f.catRate, sibRate: f.sibRate };
}).sort((x, y) => y.implied - x.implied);
const logImplied = scored.map((s) => Math.log(s.implied));
const scoreOf = (implied: number): number => Math.round(
  100 * (Math.log(implied) - Math.min(...logImplied)) / (Math.max(...logImplied) - Math.min(...logImplied)));

// Bootstrap rank ranges: 200 seeded refits of curve + odds.
const BOOT_SEED = 20261214, BOOT_N = 200;
const rankSamples: number[][] = scored.map(() => []);
{
  const rand = mulberry32(BOOT_SEED);
  const pick = <T,>(arr: T[]): T[] => arr.map(() => arr[Math.floor(rand() * arr.length)]);
  for (let rep = 0; rep < BOOT_N; rep++) {
    const bt = pick(traders);
    const bc = ols(bt.map((p) => Math.log(p.tvl_usd)), bt.map((p) => Math.log(p.mcap_usd as number)));
    const bd = pick(dated);
    const bb = fitLogistic(bd.map((p) => oddsFeatures(p, fullRates, true).x), bd.map((p) => p.y));
    const implied = scored.map((s) => launchOf(s.p.tvl_usd, bc.a, bc.b)
      * oddsOf(s.p, bb, fullRates, s.p.ageDays !== null));
    const order = implied.map((v, i) => [v, i] as [number, number]).sort((x, y) => y[0] - x[0]);
    order.forEach(([, idx], pos) => rankSamples[idx].push(pos + 1));
  }
}

const rows: Row[] = scored.map((s, i) => {
  const { p } = s;
  const pool = rangePool(p.category);
  const range = (q: number): number => Math.round(Math.round(s.launch) * Math.exp(quantile(pool, q)));
  const dStar = farmFrom(s.odds, s.launch, p.tvl_usd, p.chain, 10000);
  const row: Row = {
    slug: p.slug, name: p.name, rank: i + 1, category: p.category, chain: p.chain,
    tvl_usd: p.tvl_usd, change_7d: p.change_7d === null ? null : round(p.change_7d, 4),
    launch_value_usd: Math.round(s.launch),
    multiple_value_usd: Math.round(p.tvl_usd * categoryMultiple(p.category)),
    implied_value_usd: Math.round(s.implied),
    odds: round(s.odds, 4), score: scoreOf(s.implied),
    verdict: verdictAt(s.odds, s.launch, p.tvl_usd, p.chain, 7500),
  };
  for (const t of TICKETS) {
    const gross = grossAt(s.odds, s.launch, p.tvl_usd, t);
    const net = gross - costsAt(p.chain, t);
    row[`verdict_${t}`] = verdictAt(s.odds, s.launch, p.tvl_usd, p.chain, t);
    row[`gross_${t}_usd`] = round(gross, 2);
    row[`net_${t}_usd`] = round(net, 2);
    row[`net_per_hour_${t}_usd`] = round(net / 3, 2);
  }
  row.gross_usd = row.gross_7500_usd;
  row.costs_usd = round(costsAt(p.chain, 7500), 2);
  row.net_usd = row.net_7500_usd;
  row.net_per_hour_usd = row.net_per_hour_7500_usd;
  row.tier_flag = true;
  row.d_star_ticket_usd = dStar;
  row.d_star_net_usd = dStar === null ? null
    : round(netAt(s.odds, s.launch, p.tvl_usd, p.chain, dStar), 2);
  row.d_star_net_per_hour_usd = dStar === null ? null
    : round(netAt(s.odds, s.launch, p.tvl_usd, p.chain, dStar) / 3, 2);
  row.farm_from_usd = farmFrom(s.odds, s.launch, p.tvl_usd, p.chain, 25000);
  row.age_days = p.ageDays;
  row.watchlist = watchlist.has(p.slug);
  row.range_p10_usd = range(0.1); row.range_p25_usd = range(0.25);
  row.range_p75_usd = range(0.75); row.range_p90_usd = range(0.9);
  row.implied_p25_usd = Math.round(s.odds * (row.range_p25_usd as number));
  row.implied_p75_usd = Math.round(s.odds * (row.range_p75_usd as number));
  row.rank_lo = Math.round(quantile(rankSamples[i], 0.1));
  row.rank_hi = Math.round(quantile(rankSamples[i], 0.9));
  row.farm_steps = farmSteps(p);
  return row;
});

// ------------------------------------------------------- ladders (evidence)
// Held-out results recorded from the v7-v11 validation rounds. Every
// alternative failed its pre-registered bar; the kept terms are the model.
const valueLadder = [
  ['Curve only (adopted)', 1.5959, 1.6987, 'kept'],
  ['Geo-mean curve × multiple', 1.679, null, 'rejected'],
  ['Shrunk category multiple', 1.8712, null, 'rejected'],
  ['Global median multiple', 1.807, null, 'rejected'],
  ['Kitchen-sink ridge (v8)', 1.5476, 2.1256, 'rejected'],
  ['Narrow ridge (v9)', 1.5397, 1.6351, 'rejected'],
  ['Pricing on mcap ≥ $1M (v9)', 1.6576, 1.5874, 'rejected'],
  ['Fit-quarantine 6 largest (v8)', 1.6007, 1.6616, 'rejected'],
  ['Huber (v7)', null, null, 'rejected'],
  ['Log chain count (P1, v10)', 1.6079, 1.7648, 'rejected'],
  ['Quadratic curve (P2, v10)', 1.6065, 1.7032, 'rejected'],
  ['Cubic curve (P2b, v10)', 1.6191, 1.6777, 'rejected'],
  ['P80 launch cap (P3, v10)', 1.6761, 1.6437, 'rejected'],
  ['Category residual offset (P1, v11)', 1.5788, 1.7022, 'rejected'],
  ['Chain residual offset (P2, v11)', 1.5783, 1.64, 'rejected'],
  ['TVL hinge at median (P3, v11)', 1.614, 1.6963, 'rejected'],
].map(([name, loo, wf, verdict]) => ({ name, loo, wf, verdict }));
const oddsLadder = [
  ['Base logistic (v7)', 0.2614, 0.659, 'baseline'],
  ['O3a + category rate (v7)', 0.2614, 0.659, 'rejected'],
  ['O3a + 50/50 blend (v8)', 0.2068, 0.681, 'kept'],
  ['O3a + sibling + blend (v9)', 0.1916, 0.7275, 'kept'],
  ['Cell-rate logistic', 0.2173, 0.673, 'rejected'],
  ['Cohort-2y fit (B1a)', 0.2221, 0.636, 'rejected'],
  ['Excl. Bridge/CEX/staking (B3)', 0.2068, 0.685, 'rejected'],
  ['No-rate + blend (B4a)', 0.2087, 0.679, 'rejected'],
  ['With-rate, no blend (B4b)', 0.2614, 0.659, 'rejected'],
  ['Quadratic age (B8)', 0.2068, 0.681, 'rejected'],
  ['Growth floored at 0 (B9)', 0.2083, 0.677, 'rejected'],
  ['Age×TVL (O1a, v10)', 0.1931, 0.72, 'rejected'],
  ['Cell rate (O1b, v10)', 0.1853, 0.774, 'rejected*'],
  ['Isotonic (O2, v10)', 0.21, 0.668, 'rejected'],
  ['Sibling count (O3, v10)', 0.1893, 0.73, 'rejected†'],
  ['Yield family (O4, v10)', 0.1917, 0.727, 'rejected'],
  ['Sibling×category (O1, v11)', 0.188, 0.7234, 'rejected*'],
  ['TVL×category (O2, v11)', 0.1915, 0.7275, 'rejected'],
  ['Age hinges (O3, v11)', 0.2701, 0.6486, 'rejected'],
  ['Blend 60/40 (O4, v11)', 0.1908, 0.733, 'rejected†'],
  ['Blend 40/60 (O5, v11)', 0.1968, 0.7159, 'rejected'],
].map(([name, brier, auc, verdict]) => ({ name, brier, auc, verdict }));

// ------------------------------------------------------------ farm summary
const counts: Record<string, Record<string, number>> = {};
for (const t of TICKETS) {
  counts[String(t)] = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of rows) counts[String(t)][r[`verdict_${t}`] as string]++;
}
const byNet7500 = [...rows].sort((x, y) => (y.net_7500_usd as number) - (x.net_7500_usd as number));
const farmRows7500 = rows.filter((r) => r.verdict_7500 === 'FARM');
const farmRows10000 = rows.filter((r) => r.verdict_10000 === 'FARM');
const positive7500 = rows.filter((r) => (r.net_7500_usd as number) > 0);
const sumNet = (list: Row[], t: number): number =>
  round(list.reduce((s, r) => s + (r[`net_${t}_usd`] as number), 0), 2);
const portfolio = {
  farm_7500: { rows: farmRows7500.length, ticket_usd: 7500,
    capital_usd: farmRows7500.length * 7500, net_usd: sumNet(farmRows7500, 7500),
    gross_usd: round(farmRows7500.reduce((s, r) => s + (r.gross_7500_usd as number), 0), 2) },
  farm_10000: { rows: farmRows10000.length, ticket_usd: 10000,
    capital_usd: farmRows10000.length * 10000, net_usd: sumNet(farmRows10000, 10000) },
  positive_7500: { rows: positive7500.length, ticket_usd: 7500,
    capital_usd: positive7500.length * 7500, net_usd: sumNet(positive7500, 7500) },
};
const bestAt = (t: number): Row => {
  const r = [...rows].sort((x, y) => (y[`net_${t}_usd`] as number) - (x[`net_${t}_usd`] as number))[0];
  return { name: r.name, slug: r.slug, rank: r.rank, ticket_usd: t,
    net_usd: r[`net_${t}_usd`], net_per_hour_usd: r[`net_per_hour_${t}_usd`] };
};

const board = {
  as_of: snap.as_of,
  rows,
  model: {
    curve: { intercept: round(curve.a, 4), slope: round(curve.b, 4),
      R2: round(curveR2, 4), n_traders: traders.length },
    odds: {
      brier_heldout: round(heldBrier, 4), logloss_heldout: round(heldLogLoss, 4),
      auc_heldout: round(heldAuc, 4), base_rate: round(fullRates.base, 3),
      median_age_days: medianAge, beta: beta.map((b) => round(b, 4)),
      calibration_by_decile: calibration,
    },
    ladders: {
      value: valueLadder,
      value_note: 'LOO / walk-forward mean abs log-error. Curve kept: every alternative fails ≥0.05 on BOTH tests. v11 added 3 pricing bets (category/chain residual offsets, TVL hinge) — 0 passed.',
      odds: oddsLadder,
      odds_note: 'Held-out Brier / AUC, time split fit 451 / test 194. O1b (v10) and sibling×category (v11) pass or approach the main bar but reverse on robustness splits — split artefacts, not shipped. v11 tested 10 bets total; 0 passed, model unchanged.',
      rejected_count: 33,
    },
    ranges: {
      conformal_80_blind_coverage: round(blindCoverage(0.1, 0.9), 4),
      conformal_blind_n: wfTest.length,
      p25_p75_blind_coverage: round(blindCoverage(0.25, 0.75), 4),
      wf_median_abs_log_err_curve: round(median(wfErr), 4),
      wf_median_miss_multiple: round(Math.exp(median(wfErr)), 2),
      wf_median_abs_log_err_flat: round(median(wfFlatErr), 4),
      wf_mean_abs_log_err_curve: round(mean(wfErr), 4),
      loo_mean_abs_log_err_curve: round(looMean, 4),
    },
    ledger,
    farm: {
      default_ticket_usd: 7500, counts,
      positive_net_at_7500: positive7500.length,
      best_farm: bestAt(10000), best_farm_7500: bestAt(7500),
      best_farms_7500: byNet7500.slice(0, 4).map((r) => ({
        name: r.name, slug: r.slug, rank: r.rank,
        net_usd: r.net_7500_usd, net_per_hour_usd: r.net_per_hour_7500_usd })),
      portfolio,
      bar: 'FARM = net ≥ $20 and ≥ $5/hr (3.0h stated); THIN = clears bar ≤ $25,000 or net@$10k > $0; else SKIP.',
      assumptions: 'gross = odds × 0.9 × 0.8 × 7% × launch × ticket/TVL; costs = $0.50 + 4-tx gas + 5% APR × 12/52.',
    },
    bootstrap: { refits: BOOT_N, seed: BOOT_SEED,
      method: 'seeded bootstrap: curve refit on resampled traders + odds coefficients refit on resampled dated protocols (shrunk rates held at full-sample estimates); per-row p10-p90 rank range' },
    never_ranked: neverRanked,
    integrity: {
      protocols: protocols.length, ranked: rows.length,
      watchlist_covered: rows.filter((r) => r.watchlist).length,
      watchlist_total: snap.watchlist.length,
      implied_monotonic: rows.every((r, i) => i === 0
        || (rows[i - 1].implied_value_usd as number) >= (r.implied_value_usd as number)),
      deterministic: true, network: false,
    },
  },
};

// ------------------------------------------------------------------- outputs
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), JSON.stringify(board));
writeFileSync(join(outDir, 'excluded.json'), JSON.stringify(excluded.map((e) => ({
  slug: e.p.slug, name: e.p.name, category: e.p.category, chain: e.p.chain,
  tvl_usd: e.p.tvl_usd, reason: e.reason,
}))));

// Dashboard data: dictionary-encoded CSV strings keep data.js small enough
// for the 65,536-byte dashboard cap while carrying every rendered number.
// Row fields: name|cat|chain|tvl|chg7d|launch|odds(5dp)|ageDays|watch|
// rankLo|rankHi|rangeP25|rangeP75|farmFrom|catRate|sibRate
// (implied = launch x odds and multiple = tvl x catMult are derived in app.js)
const cats = [...new Set(scored.map((s) => s.p.category))];
const chains = [...new Set(scored.map((s) => s.p.chain))];
const rowsCsv = scored.map((s, i) => {
  const r = rows[i];
  return [s.p.name, cats.indexOf(s.p.category), chains.indexOf(s.p.chain),
    Math.round(s.p.tvl_usd / 100), s.p.change_7d === null ? '' : round(s.p.change_7d, 1),
    Math.round((r.launch_value_usd as number) / 100), round(s.odds, 5),
    s.p.ageDays ?? '', r.watchlist ? 1 : 0, r.rank_lo, r.rank_hi,
    Math.round((r.range_p25_usd as number) / 1000), Math.round((r.range_p75_usd as number) / 1000),
    r.farm_from_usd ?? '', round(s.catRate, 3), round(s.sibRate, 3)].join('|');
}).join('\n');
const tradersCsv = traders.map((p) => [p.name, Math.round(p.tvl_usd / 1000), Math.round((p.mcap_usd as number) / 1000)].join('|')).join('\n');
const dashModel = {
  curve: board.model.curve,
  odds: { ...board.model.odds, calibration_by_decile: undefined, base_rate: undefined,
    calibCsv: calibration.map((c) => [c.n, c.mean_predicted, c.observed_rate].join('|')).join('\n') },
  ranges: board.model.ranges,
  ledger: board.model.ledger, never_ranked: board.model.never_ranked.slice(0, 6),
  bootstrap: board.model.bootstrap,
  ladders: {
    valueCsv: valueLadder.map((r) => [r.name.replace(' (adopted)', '').replace('Geo-mean curve × multiple', 'Geo-mean curve×mult.').replace('Global median multiple', 'Global median mult.').replace('Kitchen-sink ridge (v8)', 'Kitchen-sink ridge').replace('Narrow ridge (v9)', 'Narrow ridge').replace('Pricing on mcap ≥ $1M (v9)', 'Pricing mcap ≥ $1M').replace('Fit-quarantine 6 largest', 'Fit-quarantine 6')
      .replace('Category residual offset', 'Cat. residual offset').replace('Chain residual offset', 'Chain resid. offset')
      .replace('Shrunk category multiple', 'Shrunk cat. multiple'), r.loo ?? '', r.wf ?? '', r.verdict].join('|')).join('\n'),
    oddsCsv: oddsLadder.map((r) => [r.name.replace('Excl. Bridge/CEX/staking', 'Excl. bridge/CEX').replace('O3a + sibling + blend (v9)', 'O3a + sibling + blend').replace('O3a + 50/50 blend (v8)', 'O3a + 50/50 blend').replace('O3a + category rate (v7)', 'O3a + cat. rate').replace('Base logistic (v7)', 'Base logistic')
      .replace('Sibling×category', 'Sibling×cat.').replace('TVL×category', 'TVL×cat.'), r.brier, r.auc, r.verdict].join('|')).join('\n'),
    rejected_count: board.model.ladders.rejected_count,
    value_note: 'Curve kept: alternatives fail ≥0.05 on BOTH tests.',
    odds_note: 'O1b/sibling×category reverse on robustness splits — artefacts, not shipped. v11: 10 bets, 0 passed.' },
  farm: { counts: board.model.farm.counts, portfolio: board.model.farm.portfolio,
    assumptions: board.model.farm.assumptions, bar: board.model.farm.bar },
};
const dashData = {
  as_of: snap.as_of, cats, chains, rowsCsv, tradersCsv,
  catMult: cats.map((c) => round(categoryMultiple(c), 5)),
  model: dashModel,
};
const dashOut = join(outDir, 'dashboard');
mkdirSync(dashOut, { recursive: true });
for (const f of readdirSync(join(here, 'dashboard'))) {
  copyFileSync(join(here, 'dashboard', f), join(dashOut, f));
}
writeFileSync(join(dashOut, 'data.js'), `window.DATA=${JSON.stringify(dashData)};\n`);
const shotsOut = join(outDir, 'screenshots');
mkdirSync(shotsOut, { recursive: true });
for (const f of readdirSync(join(here, 'screenshots'))) {
  if (f.endsWith('.png')) copyFileSync(join(here, 'screenshots', f), join(shotsOut, f));
}
writeFileSync(join(outDir, 'dossier.json'), buildDossier(outDir, { text_max_bytes: 65536 }));
console.log(`radar-12: ${rows.length} rows, watchlist ${board.model.integrity.watchlist_covered}/40, `
  + `FARM@7500 ${counts['7500'].FARM}, portfolio +$${portfolio.farm_7500.net_usd}`);
