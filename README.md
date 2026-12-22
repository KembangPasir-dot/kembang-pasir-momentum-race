# kembang-pasir-momentum-race

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/KembangPasir-dot/kembang-pasir-momentum-race/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/KembangPasir-dot/kembang-pasir-momentum-race/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

**Kembang Pasir Momentum — diversified US equities momentum desk for the predicted.gg live race**

A steady risk-adjusted rotation bot built for annualized MPPM(gamma=10), the
race metric that punishes variance and left tails far more than it rewards a
lucky spike. The bot ranks a liquid universe (SPY, QQQ and 18 mega-cap names)
by rolling momentum measured against the current price — today's move versus
prior close, five-day trend and intraday slope, scaled by recent volatility —
then holds the top eight positive names with per-name and gross exposure caps
well below buying power. Entry is layered (partial tranche near the open,
top-ups only while the trend confirms), every position carries a trailing
exit and a hard stop, and the book flattens into the session close so an
overnight gap cannot hand back the day. Tape health (SPY's move today)
scales gross exposure down on falling days instead of forcing trades.

## Layout

- `main.ts` — sandbox entrypoint (Node 22, stdlib only): copies
  `PREDICTED.json` to `/output/PREDICTED.json`. Nothing in the sandbox trades.
- `PREDICTED.json` — signed bind-by-receipt linking the fresh predicted.gg
  agent `@kembang-pasir-momentum` to this entry.
- `node/bot.mjs` — the live bot, run on the entrant's own machine against
  `https://api.predicted.gg` (paper money only). Every race order is tagged
  `client_order_id` `mf1.<commit8>.<n>`; each order is wrapped in its own
  try/catch so one bad symbol cannot kill the process.
- `node/bind.mjs` — recomputes the deterministic bind nonce and places the
  far-below-touch resting bind order.
- `tests/score.test.mjs` — offline checks of the scoring and weighting math.

## Run it

```sh
node tests/score.test.mjs
MAKEFUN_BOT_DIR=. MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
cd node && CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs
cd node && CT_API_KEY=... RACE_COMMIT8=<first 8 of submitted commit> node bot.mjs
```

API keys come from the local environment only and are never committed.
