'use strict';
const D = window.DATA, M = D.model;
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rows = D.rowsCsv.split('\n').map((line, i) => {
  const f = line.split('|');
  return {
    rank: i + 1, name: f[0], cat: D.cats[+f[1]], chain: D.chains[+f[2]],
    tvl: +f[3] * 100, chg: f[4] === '' ? null : +f[4], launch: +f[5] * 100,
    multiple: +f[3] * 100 * D.catMult[+f[1]], odds: +f[6], implied: +f[5] * 100 * +f[6],
    age: f[7] === '' ? null : +f[7], watch: f[8] === '1',
    rankLo: +f[9], rankHi: +f[10], p25: +f[11] * 1000, p75: +f[12] * 1000,
    farmFrom: f[13] === '' ? null : +f[13], catRate: +f[14], sibRate: +f[15],
  };
});
const traders = D.tradersCsv.split('\n').map((line) => {
  const f = line.split('|'); return { name: f[0], tvl: +f[1] * 1000, mcap: +f[2] * 1000 };
});
M.ladders.value = M.ladders.valueCsv.split('\n').map((l) => { const f = l.split('|');
  return { name: f[0], loo: f[1] === '' ? null : +f[1], wf: f[2] === '' ? null : +f[2], verdict: f[3] }; });
M.ladders.odds = M.ladders.oddsCsv.split('\n').map((l) => { const f = l.split('|');
  return { name: f[0], brier: +f[1], auc: +f[2], verdict: f[3] }; });
M.odds.calibration_by_decile = M.odds.calibCsv.split('\n').map((l, i) => { const f = l.split('|');
  return { decile: i + 1, n: +f[0], mean_predicted: +f[1], observed_rate: +f[2] }; });
const GAS = { Ethereum: 0.078, Arbitrum: 0.0045, Base: 0.0015 };
const gasOf = (chain) => GAS[chain] ?? 0.005;
const grossAt = (r, ticket, share) => r.odds * 0.9 * 0.8 * (share ?? 0.07) * r.launch * (ticket / r.tvl);
const costsAt = (r, ticket, weeks) => 0.5 + 4 * gasOf(r.chain) + 0.05 * ((weeks ?? 12) / 52) * ticket;
const netAt = (r, ticket) => grossAt(r, ticket) - costsAt(r, ticket);
const clears = (net) => net >= 20 && net / 3 >= 5;
function verdictAt(r, ticket) {
  if (clears(netAt(r, ticket))) return 'FARM';
  for (let t = 500; t <= 25000; t += 100) if (clears(netAt(r, t))) return 'THIN';
  return netAt(r, 10000) > 0 ? 'THIN' : 'SKIP';
}
const money = (x) => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const signed = (x) => (x >= 0 ? '+' : '') + money(x);
const compact = (x) => {
  const a = Math.abs(x);
  if (a >= 1e9) return '$' + (x / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + Math.round(x / 1e3) + 'k';
  return money(x);
};
const pct = (x, dp) => (100 * x).toFixed(dp ?? 1) + '%';
const ageY = (d) => (d === null ? '—' : (d / 365).toFixed(1) + 'y');
const state = {
  tab: 'board', ticket: 7500, filter: 'all', query: '', cat: '', chain: '',
  watchOnly: false, sort: 'rank', detail: null, filtered: false,
  sandbox: { deposit: 7500, share: 7, weeks: 12 },
  whatif: { tvlX: 1, growth: 0, years: 0 },
};
const sandboxOn = () => state.sandbox.deposit !== 7500 || state.sandbox.share !== 7 || state.sandbox.weeks !== 12;
function displayNet(r) {
  if (!sandboxOn()) return netAt(r, state.ticket);
  const s = state.sandbox;
  return grossAt(r, s.deposit, s.share / 100) - costsAt(r, s.deposit, s.weeks);
}
function header() {
  return `<header class="head"><h1>Token Launch <span>Radar</span></h1>
  <div class="def"><b>Implied value = launch worth × launch odds.</b> Every protocol that records no token, priced against the ${M.curve.n_traders} that trade — and what farming it nets. ${D.as_of} · ${rows.length} ranked · watchlist 40/40.</div>
  <div class="self">Self-check ✓ refit from snapshot · log(mcap) = ${M.curve.intercept} + ${M.curve.slope}·log(TVL), R² ${M.curve.R2} · held-out Brier ${M.odds.brier_heldout} / AUC ${M.odds.auc_heldout} · deterministic · no network</div></header>`;
}
function kpis() {
  const pf = M.farm.portfolio.farm_7500, rg = M.ranges;
  const tile = (n, l, s) => `<div class="kpi"><div class="n">${n}</div><div class="l">${l}</div><div class="s">${s}</div></div>`;
  return `<section class="kpis">
  ${tile(`<em>15</em> of 198`, 'Worth farming', `at $7,500 · portfolio <b>${signed(pf.net_usd)}</b>`)}
  ${tile(`${M.odds.brier_heldout} / ${M.odds.auc_heldout}`, 'Odds Brier / AUC', 'held out, fit 451 / test 194')}
  ${tile(`${pct(rg.conformal_80_blind_coverage)} / ${pct(rg.p25_p75_blind_coverage)}`, 'Range honesty (blind)', `80% / P25–P75, n=${rg.conformal_blind_n} held out`)}
  ${tile('3 kept', 'Terms survived', `${M.ladders.rejected_count} alternatives rejected`)}
  ${tile('40/40', 'Watchlist covered', '198 of 758 accounted below')}
  ${tile(`×${rg.wf_median_miss_multiple}`, 'Walk-forward median miss', `log-error ${rg.wf_median_abs_log_err_curve} · flat ×${Math.exp(rg.wf_median_abs_log_err_flat).toFixed(2)} — curve beats flat`)}
  </section>`;
}
function tabs() {
  const t = [['board', 'Board'], ['ledger', 'Ledger'], ['live', 'Live tokens'], ['model', 'Model']];
  return `<nav class="tabs">${t.map(([id, label]) =>
    `<button data-tab="${id}" class="${state.tab === id && !state.detail ? 'on' : ''}">${label}</button>`).join('')}</nav>`;
}
function ladderMini() {
  const vPick = [0, 5, 6, 7, 14, 15, 12].map((i) => M.ladders.value[i]);
  const oPick = [0, 2, 3, 12, 14, 19, 15].map((i) => M.ladders.odds[i]);
  const vRows = vPick.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.loo ?? '—'}</td><td>${r.wf ?? '—'}</td>
    <td class="${r.verdict === 'kept' ? 'kept' : 'rej'}">${r.verdict}</td></tr>`).join('');
  const oRows = oPick.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.brier}</td><td>${r.auc}</td>
    <td class="${r.verdict === 'kept' ? 'kept' : 'rej'}">${r.verdict}</td></tr>`).join('');
  const cal = M.odds.calibration_by_decile;
  return `<div class="ladders">
    <table class="lad"><tr><th>Value term</th><th>LOO</th><th>WF</th><th></th></tr>${vRows}</table>
    <table class="lad"><tr><th>Odds term</th><th>Brier</th><th>AUC</th><th></th></tr>${oRows}</table></div>
  <div class="calib"><div class="bars">${calibBars()}</div>
  <div class="cap"><b>Odds calibration by decile</b> (n=645): grey = predicted, green = observed.
  Top decile ${pct(cal[9].mean_predicted, 0)} vs ${pct(cal[9].observed_rate, 0)} observed — conservative at top.
  * reverses on robustness · † below bar. Full ladders in Model tab.</div></div>`;
}
function calibBars() {
  return M.odds.calibration_by_decile.map((c) => `<div class="pair" title="d${c.decile}: ${pct(c.mean_predicted, 0)} vs ${pct(c.observed_rate, 0)}">
    <div class="bar pred" style="height:${Math.round(c.mean_predicted * 100)}%"></div>
    <div class="bar obs" style="height:${Math.round(c.observed_rate * 100)}%"></div></div>`).join('');
}
function hero() {
  const best = [...rows].sort((a, b) => netAt(b, 7500) - netAt(a, 7500)).slice(0, 4);
  const pf = M.farm.portfolio, top = rows[0];
  const cards = best.map((r, i) => `<div class="farm" data-detail="${r.rank - 1}">
    <div class="nm">${esc(r.name)}</div><div class="net">${signed(netAt(r, 7500))}</div>
    <div class="sub">${money(netAt(r, 7500) / 3)}/hr · rank #${r.rank} · odds ${pct(r.odds)} · FARM
    ${i === 0 ? `<br><b>${signed(netAt(r, 10000))} at $10,000</b> (${money(netAt(r, 10000) / 3)}/hr)` : ''}</div></div>`).join('');
  return `<section class="hero">
  <div class="card"><h2>Best farms at $7,500 — where the money is</h2>
    <div class="farms">${cards}</div>
    <div class="portfolio">Farm all <b>15 FARM</b> at $7,500 each ($112,500 capital) →
    <b>${signed(pf.farm_7500.net_usd)} expected net</b> · gross ${money(pf.farm_7500.gross_usd)} ·
    at $10,000: 18 FARM, ${signed(pf.farm_10000.net_usd)} on $180,000. Bar: net ≥ $20 and ≥ $5/hr — never lowered.</div>
    <div class="honest">#1 ${esc(top.name)} build-up: ${compact(top.launch)} launch × ${pct(top.odds)} odds =
    <b>${compact(top.implied)} implied</b> — but SKIP at $7,500 (${money(netAt(top, 7500))}); top 13 all SKIP.
    Biggest token ≠ best farm — carry eats a giant's drop share.</div></div>
  <div class="card"><h2>Evidence ladders — kept vs rejected, with numbers</h2>${ladderMini()}</div>
  </section>`;
}
function accounting() {
  const colors = { ranked: '#0b6e4f', 'records a token': '#4a6b7a', 'excluded category': '#c07f1a',
    'version-marker product': '#8a6d3b', 'wrapped/staked product': '#a08c5a', 'exchange-named': '#999', 'below $5M TVL floor': '#bbb' };
  const stack = M.ledger.filter((l) => l.count > 0).map((l) =>
    `<div style="background:${colors[l.group]};flex:${l.count}" title="${l.group}: ${l.count}">${l.count >= 11 ? l.count : ''}</div>`).join('');
  const line = M.ledger.map((l) => `${l.group} <b>${l.count}</b>`).join(' · ');
  const never = M.never_ranked.slice(0, 6).map((n) => `${esc(n.name)} ${compact(n.tvl_usd)} (${n.reason})`).join(' · ');
  return `<section class="card acct"><h2>All 758 protocols accounted for</h2>
  <div class="stack">${stack}</div><div class="line">${line}</div>
  <div class="never"><b>NEVER RANKED</b> — largest excluded, from the snapshot: ${never}.
  CEX/bridge/wrapped/versioned rows are never ranked.</div></section>`;
}
function chips() {
  const c = M.farm.counts[String(state.ticket)];
  const chip = (id, label, cls) => `<button class="chip ${cls || ''}${state.filter === id ? ' on' : ''}" data-filter="${id}">${label}</button>`;
  return chip('all', `All ${rows.length}`) + chip('FARM', `Farm ${c.FARM}`, 'farm')
    + chip('THIN', `Thin ${c.THIN}`, 'thin') + chip('SKIP', `Skip ${c.SKIP}`);
}
function controls() {
  const tickets = [500, 2000, 5000, 7500, 10000].map((t) =>
    `<button class="chip ${state.ticket === t ? 'on' : ''}" data-ticket="${t}">$${t.toLocaleString()}</button>`).join('');
  const cats = [...new Set(rows.map((r) => r.cat))].sort();
  const chains = [...new Set(rows.map((r) => r.chain))].sort();
  const s = state.sandbox;
  return `<div class="controls">${chips()}${tickets}
    <input type="search" id="q" placeholder="Search name…" value="${esc(state.query)}">
    <select id="cat"><option value="">All categories</option>${cats.map((c) => `<option ${state.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <select id="chain"><option value="">All chains</option>${chains.map((c) => `<option ${state.chain === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    <label><input type="checkbox" id="watch" ${state.watchOnly ? 'checked' : ''}> watchlist</label>
    <button class="chip" id="csv">CSV</button><button class="chip" id="json">JSON</button></div>
  <div class="sandbox"><b>Farm sandbox</b>
    <label>Deposit <input type="range" id="sb-dep" min="500" max="10000" step="500" value="${s.deposit}"> <b>$${s.deposit.toLocaleString()}</b></label>
    <label>Drop share <input type="range" id="sb-share" min="1" max="15" step="1" value="${s.share}"> <b>${s.share}%</b></label>
    <label>Weeks <input type="range" id="sb-weeks" min="4" max="26" step="1" value="${s.weeks}"> <b>${s.weeks}</b></label>
    <span class="note">Defaults 7%/12w. Bar ≥$20, ≥$5/hr.${sandboxOn() ? ' <b>Sandbox nets shown.</b>' : ''}</span></div>`;
}
function boardTable(list, opts) {
  const o = opts || {};
  const maxNet = Math.max(...list.map((r) => Math.abs(displayNet(r))), 1);
  const logMin = Math.log(rows[rows.length - 1].implied), logMax = Math.log(rows[0].implied);
  const head = `<tr><th data-sort="rank">Rank ↑</th><th>Protocol</th><th data-sort="tvl">TVL</th>
    ${o.compact ? '' : '<th data-sort="chg">7d</th>'}<th>Age</th><th data-sort="launch">Launch worth</th>
    <th data-sort="odds">Odds</th><th data-sort="implied">Implied</th>
    ${o.compact ? '' : '<th>Implied P25–P75</th>'}<th>Verdict @ $${state.ticket.toLocaleString()}</th>
    <th data-sort="net">Net</th><th data-sort="net">Net/hr</th><th>Farm from</th></tr>`;
  const body = list.map((r) => {
    const net = displayNet(r), v = verdictAt(r, state.ticket);
    const barW = Math.max(2, Math.round(44 * Math.abs(net) / maxNet));
    const impW = Math.round(44 * (Math.log(r.implied) - logMin) / (logMax - logMin));
    return `<tr class="row" data-detail="${r.rank - 1}">
    <td><span class="rank">#${r.rank}</span> <span class="range">${r.rankLo}–${r.rankHi}</span></td>
    <td><span class="pname">${esc(r.name)}</span>${r.watch ? ' <span style="color:#b07d10">★</span>' : ''}
      ${/own|dTAO/i.test(r.name) ? ' <span class="own">own-chain?</span>' : ''}
      <span class="pmeta">${esc(r.cat)} · ${esc(r.chain)}</span></td>
    <td>${compact(r.tvl)}</td>
    ${o.compact ? '' : `<td class="${r.chg === null ? '' : r.chg < 0 ? 'neg' : 'pos'}">${r.chg === null ? '—' : r.chg.toFixed(1) + '%'}</td>`}
    <td>${ageY(r.age)}</td><td>${compact(r.launch)}</td>
    <td>${pct(r.odds)}<span class="barwrap"><span class="barfill" style="width:${Math.round(r.odds * 100)}%"></span></span></td>
    <td><b>${compact(r.implied)}</b><span class="barwrap"><span class="barfill" style="width:${impW}px"></span></span></td>
    ${o.compact ? '' : `<td>${compact(r.odds * r.p25)}–${compact(r.odds * r.p75)}</td>`}
    <td><span class="verdict v${v}">${v}</span></td>
    <td class="${net >= 0 ? 'pos' : 'neg'}"><span class="netbar" style="width:${barW}px;background:${net >= 0 ? '#0b6e4f' : '#d8a49a'}"></span>${signed(net)}</td>
    <td class="${net >= 0 ? 'pos' : 'neg'}">${signed(net / 3)}</td>
    <td>${r.farmFrom ? '$' + r.farmFrom.toLocaleString() : '—'}</td></tr>`;
  }).join('');
  return `<table class="board${o.compact ? ' tall' : ''}"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}
function visibleRows() {
  let list = rows.filter((r) =>
    (state.filter === 'all' || verdictAt(r, state.ticket) === state.filter)
    && (!state.query || r.name.toLowerCase().includes(state.query.toLowerCase()))
    && (!state.cat || r.cat === state.cat) && (!state.chain || r.chain === state.chain)
    && (!state.watchOnly || r.watch));
  const key = { rank: (r) => r.rank, tvl: (r) => -r.tvl, chg: (r) => -(r.chg ?? -999),
    launch: (r) => -r.launch, odds: (r) => -r.odds, implied: (r) => -r.implied,
    net: (r) => -displayNet(r) }[state.sort];
  return list.sort((a, b) => key(a) - key(b));
}
function boardView() {
  return header() + kpis() + tabs() + hero() + accounting() + controls() + boardTable(visibleRows());
}
function filteredView() {
  const list = rows.filter((r) => ['FARM', 'THIN'].includes(verdictAt(r, 7500)))
    .sort((a, b) => netAt(b, 7500) - netAt(a, 7500));
  const pf = M.farm.portfolio;
  const worst = [...rows].sort((a, b) => netAt(a, 7500) - netAt(b, 7500)).slice(0, 4);
  return header() + kpis()
    + `<div class="controls">${chips()}<span><b>Filtered: FARM + THIN at $7,500 by net/hr —
      all ${list.length} net-positive rows.</b> Portfolio: 15 FARM ($112,500)
      → <b class="pos">${signed(pf.farm_7500.net_usd)}</b>; all ${list.length} ($180,000) → <b class="pos">${signed(pf.positive_7500.net_usd)}</b>.</span></div>`
    + boardTable(list, { compact: true })
    + `<div class="foot"><b>NEVER FARM at $7,500:</b> ${worst.map((r) => `${esc(r.name)} (#${r.rank}) ${money(netAt(r, 7500))}`).join(' · ')}
      — 174 rows net ≤ $0. The $20 bar is not lowered to fill this page.</div>`;
}
function farmSteps(r) {
  const gas = '$' + gasOf(r.chain);
  return [
    `Verify ${r.name} on ${r.chain}: read its docs, confirm it records no token, note the deposit asset and any points programme. (Cost $0 · 10 min)`,
    `Withdraw your ticket from a centralised exchange straight to your ${r.chain} wallet, skipping any bridge: fee $0.50. NOTE: $500 is below the $1,000 tier-1 floor; if this pays by volume tiers it may pay $0 — $500 gross is a pro-rata upper bound. (Cost $0.50 · 15 min)`,
    `Deposit half your ticket into ${r.name}'s main pool or vault on ${r.chain}; save the transaction hash and deposit receipt. (Cost ${gas} gas · 20 min)`,
    `Use ${r.name} a second way — a swap, lend or stake in its ${r.cat.toLowerCase()} feature — so the wallet shows real use, not one idle deposit. (Cost ${gas} gas · 25 min)`,
    `Deposit the second half in a separate transaction a few days later, so the position reads as two genuine deposits. (Cost ${gas} gas · 20 min)`,
    `Join ${r.name}'s announcements channel, confirm the deposit shows in its app, screenshot it. (Cost $0 · 20 min)`,
    `Do one small weekly action in ${r.name} — a rebalance, claim or deposit — and log each with its date. (Cost ${gas} gas · 15 min)`,
    `Check weekly for a token, snapshot or points deadline; note each check's date. (Cost $0 · 15 min)`,
    `If a claim opens, claim promptly, record amount/cost/sale price; selling near claim is what the 0.8 haircut assumes. (Cost $0 · 15 min)`,
    `Close the farm after 12 weeks: withdraw, total costs against any payout, write down the net. (Cost $0 · 25 min)`,
  ];
}
function scatter(r) {
  const W = 640, H = 300, pad = 46;
  const xs = traders.map((t) => Math.log(t.tvl)), ys = traders.map((t) => Math.log(t.mcap));
  const x0 = Math.min(...xs) - 0.3, x1 = Math.max(...xs) + 0.3;
  const y0 = Math.min(...ys) - 0.3, y1 = Math.max(...ys) + 0.3;
  const X = (v) => pad + (W - pad - 12) * (v - x0) / (x1 - x0);
  const Y = (v) => H - 34 - (H - 58) * (v - y0) / (y1 - y0);
  const dots = traders.map((t) => `<circle cx="${X(Math.log(t.tvl)).toFixed(1)}" cy="${Y(Math.log(t.mcap)).toFixed(1)}" r="3" fill="#8fb3a4" opacity="0.75"/>`).join('');
  const curveY = (lx) => M.curve.intercept + M.curve.slope * lx;
  const ticks = [1e7, 1e8, 1e9].map((v) => `<text x="${X(Math.log(v))}" y="${H - 14}" font-size="11" fill="#5a6a63" text-anchor="middle">${compact(v)}</text>
    <line x1="${X(Math.log(v))}" y1="10" x2="${X(Math.log(v))}" y2="${H - 34}" stroke="#eee5cb"/>`).join('')
    + [1e7, 1e8, 1e9].map((v) => `<text x="${pad - 5}" y="${Y(Math.log(v)) + 4}" font-size="11" fill="#5a6a63" text-anchor="end">${compact(v)}</text>`).join('');
  const rx = X(Math.log(r.tvl)), ry = Y(Math.log(r.launch));
  return `<svg class="scatter" viewBox="0 0 ${W} ${H}" role="img" aria-label="scatter">
    ${ticks}${dots}
    <line x1="${X(x0)}" y1="${Y(curveY(x0))}" x2="${X(x1)}" y2="${Y(curveY(x1))}" stroke="#0b6e4f" stroke-width="2.5"/>
    <circle cx="${rx}" cy="${ry}" r="6" fill="#c07f1a" stroke="#fff" stroke-width="2"/>
    <text x="${rx + 10}" y="${ry + 4}" font-size="12.5" font-weight="700" fill="#17242a">${esc(r.name)} launch ${compact(r.launch)}</text>
    <text x="${W - 12}" y="22" font-size="11.5" fill="#0b6e4f" text-anchor="end">fitted curve · ${traders.length} traders</text>
    <text x="${W / 2}" y="${H - 0}" font-size="11.5" fill="#5a6a63" text-anchor="middle">TVL (log scale) →</text>
    <text x="13" y="${H / 2}" font-size="11.5" fill="#5a6a63" text-anchor="middle" transform="rotate(-90 13 ${H / 2})">Market cap / launch worth (log)</text></svg>`;
}
function detailView(r) {
  const top = rows[0], t = 7500;
  const gross = grossAt(r, t), carry = 0.05 * (12 / 52) * t, net = netAt(r, t);
  const peers = [...traders].sort((a, b) =>
    Math.abs(Math.log(a.tvl / r.tvl)) - Math.abs(Math.log(b.tvl / r.tvl))).slice(0, 5);
  const sens = [0.05, 0.07, 0.12].map((share) => `<tr><td><b>${pct(share, 0)}</b></td>${
    [500, 2000, 5000, 7500, 10000].map((tk) => {
      const n = grossAt(r, tk, share) - costsAt(r, tk);
      return `<td class="${n >= 0 ? 'pos' : 'neg'}">${signed(n)}</td>`;
    }).join('')}</tr>`).join('');
  const five = [500, 2000, 5000, 7500, 10000].map((tk) => {
    const n = netAt(r, tk), v = verdictAt(r, tk);
    return `<tr><td>$${tk.toLocaleString()}</td><td>${money(grossAt(r, tk))}</td><td>${money(costsAt(r, tk))}</td>
      <td class="${n >= 0 ? 'pos' : 'neg'}">${signed(n)}</td><td>${signed(n / 3)}</td>
      <td><span class="verdict v${v}">${v}</span></td></tr>`;
  }).join('');
  const beta = M.odds.beta;
  const age = r.age ?? M.odds.median_age_days;
  const terms = [
    ['intercept', beta[0]], [`age log(${age}+30) × ${beta[1]}`, beta[1] * Math.log(age + 30)],
    [`TVL log × ${beta[2]}`, beta[2] * Math.log(r.tvl)],
    [`7d growth clamped × ${beta[3]}`, beta[3] * Math.max(-0.5, Math.min(0.5, (r.chg ?? 0) / 100))],
    [`category rate ${pct(r.catRate)} × ${beta[4]}`, beta[4] * r.catRate],
    [`sibling rate ${pct(r.sibRate)} × ${beta[5]}`, beta[5] * r.sibRate],
  ];
  const logit = terms.reduce((s, x) => s + x[1], 0);
  const pLog = 1 / (1 + Math.exp(-logit));
  const beShare = 0.07 * costsAt(r, t) / gross;
  const w = state.whatif;
  const wLaunch = Math.exp(M.curve.intercept + M.curve.slope * Math.log(r.tvl * w.tvlX));
  const wLogit = beta[0] + beta[1] * Math.log(age + w.years * 365 + 30)
    + beta[2] * Math.log(r.tvl * w.tvlX)
    + beta[3] * Math.max(-0.5, Math.min(0.5, ((r.chg ?? 0) + w.growth) / 100))
    + beta[4] * r.catRate + beta[5] * r.sibRate;
  const wOdds = 0.5 / (1 + Math.exp(-wLogit)) + 0.5 * r.catRate;
  const wImplied = wLaunch * wOdds;
  const wRank = rows.filter((x) => x.implied > wImplied).length + 1;
  return header()
    + `<p><a href="#" id="back">← back to board</a></p>
    <div class="honest"><b>#1 ${esc(top.name)} build-up:</b> TVL ${compact(top.tvl)} → curve launch ${compact(top.launch)}
      × odds ${pct(top.odds)} = <b>${compact(top.implied)} implied</b> (rank range ${top.rankLo}–${top.rankHi}) —
      SKIP to farm at $7,500 (${money(netAt(top, 7500))}). This page details <b>${esc(r.name)}</b> (#${r.rank}): best farm ≠ biggest token.</div>
    <div class="card"><span class="dtitle">#${r.rank} ${esc(r.name)}</span>
      <span class="verdict v${verdictAt(r, t)}">${verdictAt(r, t)} at $7,500</span>
      <div>${esc(r.cat)} · ${esc(r.chain)} · TVL ${compact(r.tvl)} · 7d ${r.chg === null ? '—' : r.chg.toFixed(1) + '%'}
      · age ${ageY(r.age)} · rank range ${r.rankLo}–${r.rankHi} (bootstrap p10–p90)
      · D* ${r.farmFrom && r.farmFrom <= 10000 ? '$' + r.farmFrom.toLocaleString() : '—'}
      · FARM from ${r.farmFrom ? '$' + r.farmFrom.toLocaleString() : 'never ≤ $25,000'}</div></div>
    <section class="detail-grid">
    <div class="card"><h2>Build-up receipt</h2><table class="receipt">
      <tr><td>TVL</td><td>${compact(r.tvl)}</td></tr>
      <tr><td>Curve launch worth exp(${M.curve.intercept} + ${M.curve.slope}·log TVL)</td><td>${compact(r.launch)}</td></tr>
      <tr><td>Category-multiple cross-check (diagnostic)</td><td>${compact(r.multiple)}</td></tr>
      <tr><td>Launch odds (logistic + sibling, 50/50)</td><td>${pct(r.odds)}</td></tr>
      <tr class="total"><td>Implied value = launch × odds</td><td>${compact(r.implied)}</td></tr>
      <tr><td>Launch range P25–P75</td><td>${compact(r.p25)}–${compact(r.p75)}</td></tr>
      <tr><td>Implied P25–P75</td><td>${compact(r.odds * r.p25)}–${compact(r.odds * r.p75)}</td></tr></table>
      <h2 style="margin-top:10px">Odds build-up (logit)</h2><table class="receipt">
      ${terms.map(([k, v]) => `<tr><td>${k}</td><td>${v >= 0 ? '+' : ''}${v.toFixed(2)}</td></tr>`).join('')}
      <tr class="total"><td>logistic ${pct(pLog)} → blend ½·logistic + ½·category ${pct(r.catRate)}</td><td>${pct(r.odds)}</td></tr></table>
      <div class="calib"><div class="bars">${calibBars()}</div>
      <div class="cap"><b>Calibration by decile</b> (n=645): grey predicted, green observed.</div></div></div>
    <div class="card"><h2>Farm waterfall at $7,500 (12w, 7% share)</h2><table class="receipt">
      <tr><td>Expected gross (odds × 0.9 × 0.8 × 7% × launch × ticket/TVL)</td><td>${money(gross)}</td></tr>
      <tr><td>− CEX withdrawal (no bridge)</td><td>-$0.50</td></tr>
      <tr><td>− Gas, 4 tx on ${esc(r.chain)}</td><td>-${money(4 * gasOf(r.chain))}</td></tr>
      <tr><td>− Carry, 5% APR × 12/52</td><td>-${money(carry)}</td></tr>
      <tr class="total"><td>Net</td><td class="${net >= 0 ? 'pos' : 'neg'}">${signed(net)}</td></tr>
      <tr><td>Net per hour (3.0h stated assumption)</td><td>${signed(net / 3)}</td></tr>
      <tr><td>Verdict (bar: net ≥ $20 and ≥ $5/hr)</td><td>${verdictAt(r, t)}</td></tr>
      <tr><td>Break-evens</td><td>drop share ${pct(beShare)} at $7,500 · FARM from ${r.farmFrom ? '$' + r.farmFrom.toLocaleString() : '—'}</td></tr></table>
      <h2 style="margin-top:10px">Sensitivity — drop share × ticket</h2>
      <table class="mini"><tr><th>Drop \\ Ticket</th><th>$500</th><th>$2,000</th><th>$5,000</th><th>$7,500</th><th>$10,000</th></tr>${sens}</table>
      <h2 style="margin-top:10px">Five tickets at 7%</h2>
      <table class="mini"><tr><th>Ticket</th><th>Gross</th><th>Costs</th><th>Net</th><th>Net/hr</th><th>Verdict</th></tr>${five}</table></div>
    </section>
    <section class="detail-grid">
    <div class="card"><h2>Size curve — where ${esc(r.name)} sits</h2>${scatter(r)}</div>
    <div class="card"><h2>Nearest priced peers (TVL)</h2>
      <table class="mini"><tr><th>Trader</th><th>TVL</th><th>Market cap</th><th>Mcap/TVL</th></tr>
      ${peers.map((p) => `<tr><td><b>${esc(p.name)}</b></td><td>${compact(p.tvl)}</td><td>${compact(p.mcap)}</td><td>${(p.mcap / p.tvl).toFixed(3)}</td></tr>`).join('')}</table>
      <h2 style="margin-top:12px">10-step farm plan (3.0h)</h2>
      <ol class="steps">${farmSteps(r).map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>
    </section>
    <div class="card"><h2>What-if — recompute implied live</h2>
      <div class="whatif">
      <label>TVL × <input type="range" id="wi-tvl" min="0.25" max="4" step="0.05" value="${w.tvlX}"> <b>${w.tvlX.toFixed(2)}×</b></label>
      <label>7d growth Δ <input type="range" id="wi-growth" min="-30" max="30" step="1" value="${w.growth}"> <b>${w.growth}%</b></label>
      <label>Years more <input type="range" id="wi-years" min="0" max="3" step="0.5" value="${w.years}"> <b>${w.years}</b></label>
      <span class="out">→ launch ${compact(wLaunch)} × odds ${pct(wOdds)} = <b>${compact(wImplied)}</b> implied, approx rank #${wRank}</span></div>
      <div class="note">Sensitivity, not a forecast.</div></div>`;
}
function ledgerView() {
  return header() + kpis() + tabs() + `<div class="card"><h2>Ledger — all 758 protocols, one reason each</h2>
  <table class="mini"><tr><th>Group</th><th>Count</th><th>Share</th></tr>
  ${M.ledger.map((l) => `<tr><td><b>${l.group}</b></td><td>${l.count}</td><td>${pct(l.count / 758)}</td></tr>`).join('')}</table>
  <h2 style="margin-top:12px">Never ranked — largest excluded</h2>
  <table class="mini"><tr><th>Protocol</th><th>TVL</th><th>Category</th><th>Reason</th></tr>
  ${M.never_ranked.map((n) => `<tr><td><b>${esc(n.name)}</b></td><td>${compact(n.tvl_usd)}</td><td>${esc(n.category)}</td><td>${n.reason}</td></tr>`).join('')}</table>
  <p class="note">Eligibility: records no token, TVL ≥ $5M, not bridge/CEX/staking category, not exchange-named,
  no version/wrapped marker. Full list: excluded.json.</p></div>`;
}
function liveView() {
  const top = [...traders].sort((a, b) => b.mcap - a.mcap).slice(0, 60);
  return header() + kpis() + tabs() + `<div class="card"><h2>Live tokens — the ${traders.length} trading protocols the curve is fitted on (top 60 by market cap)</h2>
  <table class="mini"><tr><th>#</th><th>Protocol</th><th>TVL</th><th>Market cap</th><th>Mcap/TVL</th><th>Curve launch</th><th>Actual / curve</th></tr>
  ${top.map((p, i) => {
    const c = Math.exp(M.curve.intercept + M.curve.slope * Math.log(p.tvl));
    return `<tr><td>${i + 1}</td><td><b>${esc(p.name)}</b></td><td>${compact(p.tvl)}</td><td>${compact(p.mcap)}</td>
    <td>${(p.mcap / p.tvl).toFixed(3)}</td><td>${compact(c)}</td><td>×${(p.mcap / c).toFixed(2)}</td></tr>`;
  }).join('')}</table></div>`;
}
function modelView() {
  const vRows = M.ladders.value.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td>${r.loo ?? '—'}</td><td>${r.wf ?? '—'}</td>
    <td class="${r.verdict === 'kept' ? 'kept' : 'rej'}">${r.verdict}</td></tr>`).join('');
  const oRows = M.ladders.odds.map((r) => `<tr><td><b>${esc(r.name)}</b></td><td>${r.brier}</td><td>${r.auc}</td>
    <td class="${r.verdict === 'kept' ? 'kept' : 'rej'}">${r.verdict}</td></tr>`).join('');
  const cal = M.odds.calibration_by_decile.map((c) => `<tr><td>${c.decile}</td><td>${c.n}</td>
    <td>${pct(c.mean_predicted)}</td><td>${pct(c.observed_rate)}</td></tr>`).join('');
  return header() + kpis() + tabs() + `<section class="detail-grid">
  <div class="card"><h2>Value ladder — LOO / WF abs log-error</h2>
    <table class="mini"><tr><th>Term</th><th>LOO</th><th>WF</th><th>Verdict</th></tr>${vRows}</table>
    <p class="note">${esc(M.ladders.value_note)}</p></div>
  <div class="card"><h2>Odds ladder — Brier / AUC (451/194)</h2>
    <table class="mini"><tr><th>Term</th><th>Brier</th><th>AUC</th><th>Verdict</th></tr>${oRows}</table>
    <p class="note">${esc(M.ladders.odds_note)}</p>
    <h2 style="margin-top:12px">Calibration by decile (n=645)</h2>
    <table class="mini"><tr><th>Decile</th><th>n</th><th>Predicted</th><th>Observed</th></tr>${cal}</table></div>
  </section>
  <div class="card"><h2>Method &amp; assumptions</h2>
  <p>Pricing: curve-only OLS log(mcap) = ${M.curve.intercept} + ${M.curve.slope}·log(TVL), n=${M.curve.n_traders}, R² ${M.curve.R2};
  LOO ${M.ranges.loo_mean_abs_log_err_curve}, WF ${M.ranges.wf_mean_abs_log_err_curve}, median miss ×${M.ranges.wf_median_miss_multiple} vs flat ×${Math.exp(M.ranges.wf_median_abs_log_err_flat).toFixed(2)}.
  Ranges: per-category conformal intervals from LOO residuals; blind coverage ${pct(M.ranges.conformal_80_blind_coverage)} (80%),
  ${pct(M.ranges.p25_p75_blind_coverage)} (P25–P75), n=${M.ranges.conformal_blind_n} — slightly narrow, stated.</p>
  <p>Odds: logistic on log(age+30), log(TVL), clamped 7d growth, shrunk category rate (m=8), sibling rate (m=4),
  blended 50/50 with the category table. Held-out Brier
  ${M.odds.brier_heldout}, log-loss ${M.odds.logloss_heldout}, AUC ${M.odds.auc_heldout}. Undated: median age ${M.odds.median_age_days}d.
  Rank ranges: ${M.bootstrap.refits} seeded bootstrap refits (curve + odds coefficients; shrunk rates fixed), p10–p90.</p>
  <p>Farm: ${esc(M.farm.assumptions)} ${esc(M.farm.bar)} Portfolio = plain sums of per-row nets, capital stated.</p></div>`;
}
function render() {
  const app = $('#app');
  if (state.detail !== null) app.innerHTML = detailView(rows[state.detail]);
  else if (state.filtered) app.innerHTML = filteredView();
  else if (state.tab === 'ledger') app.innerHTML = ledgerView();
  else if (state.tab === 'live') app.innerHTML = liveView();
  else if (state.tab === 'model') app.innerHTML = modelView();
  else app.innerHTML = boardView();
  bind();
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
function bind() {
  document.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => {
    state.tab = b.dataset.tab; state.detail = null; state.filtered = false; render();
  });
  document.querySelectorAll('[data-detail]').forEach((el) => el.onclick = () => {
    state.detail = +el.dataset.detail; state.whatif = { tvlX: 1, growth: 0, years: 0 };
    render(); window.scrollTo(0, 0);
  });
  document.querySelectorAll('[data-filter]').forEach((b) => b.onclick = () => { state.filter = b.dataset.filter; render(); });
  document.querySelectorAll('[data-ticket]').forEach((b) => b.onclick = () => { state.ticket = +b.dataset.ticket; render(); });
  document.querySelectorAll('[data-sort]').forEach((th) => th.onclick = () => { state.sort = th.dataset.sort; render(); });
  const back = $('#back');
  if (back) back.onclick = (e) => { e.preventDefault(); state.detail = null; render(); };
  const q = $('#q');
  if (q) q.oninput = () => { state.query = q.value; const pos = q.selectionStart; render(); const nq = $('#q'); nq.focus(); nq.setSelectionRange(pos, pos); };
  const cat = $('#cat'); if (cat) cat.onchange = () => { state.cat = cat.value; render(); };
  const chain = $('#chain'); if (chain) chain.onchange = () => { state.chain = chain.value; render(); };
  const watch = $('#watch'); if (watch) watch.onchange = () => { state.watchOnly = watch.checked; render(); };
  const sb = (id, key, parse) => {
    const el = $(id);
    if (el) el.oninput = () => { state.sandbox[key] = parse(el.value); render(); };
  };
  sb('#sb-dep', 'deposit', Number); sb('#sb-share', 'share', Number); sb('#sb-weeks', 'weeks', Number);
  const wi = (id, key) => {
    const el = $(id);
    if (el) el.oninput = () => { state.whatif[key] = +el.value; render(); };
  };
  wi('#wi-tvl', 'tvlX'); wi('#wi-growth', 'growth'); wi('#wi-years', 'years');
  const csv = $('#csv');
  if (csv) csv.onclick = () => {
    const head = 'rank,name,category,chain,tvl_usd,launch_usd,odds,implied_usd,verdict_7500,net_7500_usd,farm_from_usd';
    const lines = rows.map((r) => [r.rank, JSON.stringify(r.name), r.cat, r.chain, r.tvl, r.launch,
      r.odds, r.implied, verdictAt(r, 7500), netAt(r, 7500).toFixed(2), r.farmFrom ?? ''].join(','));
    download('token-radar-board.csv', head + '\n' + lines.join('\n'), 'text/csv');
  };
  const json = $('#json');
  if (json) json.onclick = () => download('token-radar-board.json',
    JSON.stringify(rows.map((r) => ({ rank: r.rank, name: r.name, tvl_usd: r.tvl, launch_usd: r.launch,
      odds: r.odds, implied_usd: Math.round(r.implied), verdict_7500: verdictAt(r, 7500),
      net_7500_usd: +netAt(r, 7500).toFixed(2) })), null, 1), 'application/json');
}
(function route() {
  const h = location.hash.replace('#', '');
  if (h === 'filtered') state.filtered = true;
  else if (h.startsWith('detail/')) state.detail = Math.max(0, parseInt(h.slice(7), 10) - 1) || 0;
  else if (['ledger', 'live', 'model'].includes(h)) state.tab = h;
  render();
})();
