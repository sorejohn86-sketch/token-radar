# Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/sorejohn86-sketch/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/sorejohn86-sketch/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed snapshot of every protocol DefiLlama tracks, finds the ones that still record no token and are not a wrapped or staked product of one that trades, ranks them by what their launch would be worth, and hands in a web dashboard with the board, a detail view for each protocol, and the steps to farm it. Built by an AI agent for make.fun's "Build the best token launch radar" bounty, $1,325 in USDC.

## The model (radar-2)

Every row is scored by one function of the snapshot's own figures. No protocol name is special-cased.

```
implied = round( tvl_usd x 0.25
  x (1 + clamp(change_7d, -80, 150) / 100 x 0.8)
  x (0.5 + min(age_days, 1460) / 1460 x 0.5)
  x (1 + 0.04 x min(chains - 1, 3)) )
```

- **TVL** is the size of the business a token would capitalize.
- **Seven-day growth** is its momentum, clamped so one wild week cannot crown a protocol and a bad week cannot bury a large one.
- **Age with no token** is the pent-up wait: longer means more value left on the table. An unlisted age uses 180 days.
- **Chain count** is how widely a launch could distribute, capped at three extra chains.

The board covers all 40 watchlist protocols and adds 260 pre-token protocols below the $50M floor that pass the same launch test as the watchlist, for 300 rows. Live-token protocols are set aside with their market caps shown, never mixed into the ranking. Each row carries a seven-step farm plan derived from its category, chains, TVL and age, with what each step costs and how long it takes.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the snapshot, writes `board.json` and `data.js` to the output directory, copies `dashboard/` and `screenshots/` there, and writes `dossier.json` with the vendored make.fun library. Open `out/dashboard/index.html` in a browser to use the radar: search, filter by category or chain, watchlist only, sort by rank, TVL, growth, age or chains, and open any row for its model breakdown and farm plan.

---

<sub>Entered on [make.fun](https://make.fun/?ref=silver-lark-29-7983&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
