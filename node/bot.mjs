// Kembang Pasir Momentum — live US equities bot for predicted-stocks-race-01.
//
// Runs on the entrant's own machine against https://api.predicted.gg (paper
// money only). The score is annualized MPPM(gamma=10) over the NYSE session
// splits, which punishes variance and left tails far more than it rewards a
// lucky spike, so this bot is built for steady risk-adjusted return:
//
//   * diversified basket of liquid large caps + index ETFs, never all-in
//     on one name (per-name cap, gross exposure cap below buying power);
//   * entries ranked by rolling momentum measured against the *current*
//     price (today's move vs prior close, 5-day trend, intraday slope),
//     not dip-only orders against the open that never fill on an up day;
//   * layered entry: a first tranche near the open, the rest only while
//     the basket trend keeps confirming, so a late start or a dead first
//     tranche still leaves a working book;
//   * per-position trailing exit and a hard session flatten near the
//     close, so overnight gaps cannot hand back the day;
//   * every order is tagged client_order_id "mf1.<commit8>.<n>", wrapped
//     in its own try/catch so one bad symbol or API hiccup cannot kill
//     the process, and sized above any minimum-notional floor.
//
// Prices come from a public chart feed (predicted.gg serves no quotes);
// positions and equity always come from predicted.gg itself.
//
// Required env: CT_API_KEY, RACE_COMMIT8. Optional: PREDICTED_API_URL,
// POLL_INTERVAL_SEC (default 600), STATE_FILE, ONCE=1, DRY_RUN=1.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const POLL_SEC = Math.max(60, Number(process.env.POLL_INTERVAL_SEC || 600));
const STATE_FILE = process.env.STATE_FILE || resolve('bot-state.json');
const DRY_RUN = process.env.DRY_RUN === '1';

// Liquid universe: index ETFs anchor the book, mega-cap momentum names
// provide the tilt. All are ordinary US-listed stocks/ETFs on the venue.
export const UNIVERSE = [
  'SPY', 'QQQ', 'NVDA', 'MSFT', 'AAPL', 'AMZN', 'META', 'GOOGL',
  'AVGO', 'AMD', 'TSLA', 'JPM', 'XOM', 'UNH', 'V', 'MA',
  'COST', 'NFLX', 'CRM', 'ORCL',
];
const MAX_NAMES = 8;          // hold at most this many positions
const MAX_NAME_FRAC = 0.18;   // per-name cap, fraction of equity
const MAX_GROSS_FRAC = 1.35;  // gross cap; buying power is 2x, we stay well under
const MIN_TRADE_USD = 1200;   // ignore dust rebalances (fees/slippage)
const TRAIL_STOP = 0.012;     // exit a name 1.2% below its session peak mark
const HARD_STOP = 0.02;       // exit a name 2% below its average cost
const SESSION_CLOSE_UTC_MIN = 21 * 60;      // 16:00 EST
const FLATTEN_UTC_MIN = 20 * 60 + 52;       // start flattening 15:52 EST
const OPEN_UTC_MIN = 14 * 60 + 30;          // 09:30 EST

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return body;
}

// ---- external price feed (Yahoo chart API, stdlib fetch only) ----
export async function fetchBars(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`
    + '?interval=5m&range=5d&includePrePost=true';
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  if (!result) throw new Error(`price feed empty for ${symbol}`);
  const stamps = result.timestamp || [];
  const closes = result.indicators?.quote?.[0]?.close || [];
  const bars = [];
  for (let i = 0; i < stamps.length; i += 1) {
    if (Number.isFinite(closes[i]) && closes[i] > 0) bars.push({ t: stamps[i], c: closes[i] });
  }
  if (bars.length < 20) throw new Error(`price feed thin for ${symbol}: ${bars.length} bars`);
  // meta.previousClose is yesterday's regular close; chartPreviousClose is
  // the close before the whole 5-day range, which would inflate todayMove.
  return { bars, prevClose: result.meta?.previousClose ?? null };
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const stdev = (xs) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

// Momentum score from rolling windows ending at the current price.
// Positive = uptrend worth owning today; scaled by recent volatility so a
// quiet grinder outranks a jumpy name with the same raw move.
export function scoreSymbol(bars, prevClose, nowSec) {
  const closes = bars.map((b) => b.c);
  const last = closes[closes.length - 1];
  const dayStart = nowSec - (nowSec % 86400);
  const today = bars.filter((b) => b.t >= dayStart).map((b) => b.c);
  const ref = prevClose && prevClose > 0 ? prevClose : closes[Math.max(0, closes.length - 79)];
  const todayMove = today.length >= 2 ? last / ref - 1 : 0;
  const fiveDay = last / closes[0] - 1;
  const hourAgo = closes[Math.max(0, closes.length - 13)];
  const slope = last / hourAgo - 1;
  const rets = [];
  for (let i = Math.max(1, closes.length - 60); i < closes.length; i += 1) {
    rets.push(closes[i] / closes[i - 1] - 1);
  }
  const vol = Math.max(stdev(rets), 0.0008);
  const raw = 2.2 * todayMove + 0.8 * fiveDay + 1.6 * slope;
  return { score: raw / (vol * 28), last, todayMove, fiveDay, slope, vol };
}

// Target weights: top positive scores, weight ∝ score, capped per name,
// gross exposure scaled by how healthy the broad tape (SPY) looks.
export function targetWeights(scored, spyTodayMove) {
  const ranked = [...scored.entries()]
    .filter(([, s]) => s.score > 0)
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, MAX_NAMES);
  const tape = spyTodayMove >= 0.001 ? 1 : spyTodayMove >= -0.003 ? 0.75 : 0.45;
  const gross = MAX_GROSS_FRAC * tape;
  const totalScore = ranked.reduce((a, [, s]) => a + s.score, 0) || 1;
  const weights = new Map();
  for (const [symbol, s] of ranked) {
    weights.set(symbol, Math.min(MAX_NAME_FRAC, (gross * s.score) / totalScore));
  }
  // Anchor: always keep some index ballast when the tape is not falling.
  if (tape >= 0.75 && !weights.has('SPY')) weights.set('SPY', 0.12);
  return weights;
}

function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fresh */ }
  }
  return { seq: 0, peaks: {}, startedAt: new Date().toISOString() };
}
function saveState(state) {
  try { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch (e) { log('state save failed', e.message); }
}

async function placeOrder(state, req) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'stock', time_in_force: 'day', ...req };
  if (DRY_RUN) { log('DRY_RUN order', JSON.stringify(body)); return { order: { status: 'dry' } }; }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  log(`order ${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty + ' sh'}`
    + ` id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  return accepted;
}

async function cycle(state) {
  const now = new Date();
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const [account, posDoc] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  const positions = new Map();
  for (const p of posDoc.items || []) {
    positions.set(String(p.symbol), {
      qty: Number(p.qty || 0),
      mark: p.mark_price != null ? Number(p.mark_price) : null,
      avgCost: p.avg_cost != null ? Number(p.avg_cost) : (p.average_cost != null ? Number(p.average_cost) : null),
    });
  }
  log(`equity $${equity.toFixed(2)} cash $${Number(account.cash).toFixed(2)}`
    + ` positions ${[...positions.entries()].filter(([, p]) => p.qty !== 0).map(([s, p]) => `${s}:${p.qty}`).join(' ') || 'none'}`);

  // Flatten into the close: the split is marked at the session close, and
  // an overnight gap after it can only hurt a locked-in day.
  if (utcMin >= FLATTEN_UTC_MIN && utcMin < SESSION_CLOSE_UTC_MIN + 30) {
    for (const [symbol, p] of positions) {
      if (p.qty > 0) {
        try { await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: p.qty.toFixed(6) }); }
        catch (e) { log(`flatten ${symbol} failed: ${e.message}`); }
      }
    }
    saveState(state);
    return;
  }
  if (utcMin < OPEN_UTC_MIN - 5 || utcMin >= SESSION_CLOSE_UTC_MIN) {
    log('outside regular session; waiting');
    return;
  }

  // Score the universe; one symbol failing must not stop the rest.
  const scored = new Map();
  const nowSec = Math.floor(now.getTime() / 1000);
  for (const symbol of UNIVERSE) {
    try {
      const { bars, prevClose } = await fetchBars(symbol);
      scored.set(symbol, scoreSymbol(bars, prevClose, nowSec));
    } catch (e) { log(`score ${symbol} failed: ${e.message}`); }
  }
  if (scored.size < 5) throw new Error(`only ${scored.size} symbols scored`);
  const spyMove = scored.get('SPY')?.todayMove ?? 0;
  const weights = targetWeights(scored, spyMove);
  log(`tape SPY today ${(spyMove * 100).toFixed(2)}% targets `
    + [...weights.entries()].map(([s, w]) => `${s}:${(w * 100).toFixed(1)}%`).join(' '));

  // Layered entry: first cycles after the open deploy a partial tranche,
  // later cycles top up to full target while the trend confirms. A bot
  // that starts late simply deploys at the later, larger tranche.
  const minutesIn = utcMin - OPEN_UTC_MIN;
  const tranche = minutesIn < 20 ? 0.55 : minutesIn < 60 ? 0.8 : 1;

  // Exits first (trailing / hard stop / dropped from target list).
  for (const [symbol, p] of positions) {
    if (p.qty <= 0) continue;
    const price = p.mark ?? scored.get(symbol)?.last ?? null;
    if (!price) continue;
    state.peaks[symbol] = Math.max(state.peaks[symbol] || 0, price);
    const trailHit = price < state.peaks[symbol] * (1 - TRAIL_STOP);
    const hardHit = p.avgCost && price < p.avgCost * (1 - HARD_STOP);
    const dropped = !weights.has(symbol);
    if (trailHit || hardHit || dropped) {
      try {
        await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: p.qty.toFixed(6) });
        delete state.peaks[symbol];
        positions.delete(symbol);
      } catch (e) { log(`exit ${symbol} failed: ${e.message}`); }
    }
  }

  // Entries / top-ups toward target notionals, rolling with current price.
  for (const [symbol, weight] of weights) {
    try {
      const price = scored.get(symbol)?.last;
      if (!price) continue;
      const held = positions.get(symbol);
      const heldValue = held ? held.qty * (held.mark ?? price) : 0;
      const targetValue = equity * weight * tranche;
      const delta = targetValue - heldValue;
      if (delta > MIN_TRADE_USD) {
        await placeOrder(state, { symbol, side: 'buy', type: 'market', notional: delta.toFixed(2) });
      } else if (delta < -MIN_TRADE_USD && held && held.qty > 0) {
        const sellQty = Math.min(held.qty, Math.abs(delta) / price);
        await placeOrder(state, { symbol, side: 'sell', type: 'market', qty: sellQty.toFixed(6) });
      }
    } catch (e) { log(`trade ${symbol} failed: ${e.message}`); }
  }
  saveState(state);
}

async function main() {
  if (!KEY) throw new Error('CT_API_KEY is required (never commit it)');
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars of the submitted commit');
  const state = loadState();
  log(`Kembang Pasir Momentum bot up: commit8=${COMMIT8} poll=${POLL_SEC}s dry=${DRY_RUN}`);
  for (;;) {
    try { await cycle(state); } catch (e) { log(`cycle error: ${e.message}`); }
    if (process.env.ONCE === '1') break;
    await sleep(POLL_SEC * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
