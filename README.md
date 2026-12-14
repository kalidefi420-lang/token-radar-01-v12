# token-radar v12

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/kalidefi420-lang/token-radar-01-v12/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/kalidefi420-lang/token-radar-01-v12/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that ranks every DefiLlama protocol that still
records no token by what its launch could be worth — implied value =
launch worth × launch odds — and shows what farming each one would
actually net. Entry for make.fun's "Build the best token launch
radar" bounty (token-radar-01).

## Model

- **Pricing:** curve-only OLS, log(mcap) = 6.9646 + 0.5223·log(TVL),
  fitted on the 128 trading protocols in the sealed snapshot
  (2026-11-14). LOO mean abs log-error 1.5959, walk-forward 1.6987,
  walk-forward median miss ×3.41 (flat baseline ×3.77). 15 pricing
  alternatives were tested and rejected on held-out data; the ladders
  are on the dashboard, with numbers.
- **Launch odds:** logistic on log(age+30), log(TVL), clamped 7-day
  growth, shrunk category launch rate and sibling rate, blended 50/50
  with the category table. Held-out Brier 0.1916, AUC 0.7275.
  Calibration by decile is charted on the board and detail pages.
- **Ranges:** per-category conformal intervals; blind walk-forward
  coverage 72.4% (80% range) and 44.8% (P25–P75) — stated on the page.
  Rank ranges from 200 seeded bootstrap refits.
- **Farm economics:** gross = odds × 0.9 sybil-survival × 0.8
  realization × 7% drop share × launch × ticket/TVL; costs = $0.50
  withdrawal + 4-transaction gas + 5% APR carry over 12 weeks.
  FARM = net ≥ $20 and ≥ $5/hr at the ticket (3.0h stated assumption);
  THIN = farms only at a larger ticket; else SKIP. Default ticket
  $7,500: 15 FARM / 9 THIN / 174 SKIP, best farm MetalX Swap +$84.57
  (+$112.93 at $10,000). Farming all 15 FARM rows at $7,500 each
  ($112,500 capital) nets +$612.66 expected. The top 13 by implied
  value are all SKIP — the page says so.

## Run

Node 22+, standard library only, no network:

```
MAKEFUN_INPUT_DIR=input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Writes `board.json` (198 rows, watchlist 40/40), `excluded.json`,
`dashboard/` (static board with detail views, filters, sandbox,
tabs, CSV/JSON export), `screenshots/` and `dossier.json` via the
vendored kit library. Two runs are byte-identical.
