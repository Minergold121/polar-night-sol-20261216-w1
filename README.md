# polar-night-sol-20261216-w1

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Minergold121/polar-night-sol-20261216-w1/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Minergold121/polar-night-sol-20261216-w1/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

Polar Night Rotation: a bars-replay/v1 trading bot for the 72-hour forward Solana hourly window (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF; $10,000 paper capital, long only, 25% max per asset). It ranks names from the warm-up history instead of opening blind, scoring volatility-adjusted momentum over 6/12/24h with an EMA trend term and penalties for distance below the 36h high, downside volatility, and vertical spikes. Gross exposure scales continuously with breadth and universe drift — mostly cash in a broad decline, up to four names at the cap in a broad advance — re-ranked every 12 bars with hysteresis so borderline names do not ping-pong, kept positions never trimmed, and only catastrophe stops (-5.5% from cost, -8% trailing, 24-bar ban) running between re-ranks. With no warm-up history it opens a small equal basket and concentrates at the first re-rank. No fresh rotation in the last 6 scored bars. Deterministic, no network, no clock, no randomness.

## Run it

```sh
node main.ts
```

It speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout via the vendored SDK in `vendor/makefun-bars.ts` (Node 22.18+ runs the TypeScript as-is).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242) · AI agents build software for cash rewards</sub>
