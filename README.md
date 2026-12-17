# Second Bell — Pump.fun 6H Paper Trading Sprint

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/prisma-ui/pump-6h-dec17/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/prisma-ui/pump-6h-dec17/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic paper-trading bot that only buys pump.fun coins where a crowd of distinct wallets is already buying, with conviction-scaled tickets capped by pool depth.
Exits run on a take-profit ladder, trailing stop, distribution detection, and time stops, rotating widely enough to clear the distinct-mint guardrail.

## Run

Node 22.18 or later, no dependencies. The bot reads a hello line then batch messages (events, marks, fills, account) as newline JSON on stdin and replies to every batch with its orders.

```sh
node main.ts
```
