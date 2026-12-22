// Offline checks for the momentum scoring, weighting caps and bind nonce.
import assert from 'node:assert/strict';
import { scoreSymbol, targetWeights, UNIVERSE } from '../node/bot.mjs';
import { bindNonce } from '../node/bind.mjs';

const nowSec = Math.floor(Date.now() / 1000);
const rising = Array.from({ length: 400 }, (_, i) => ({ t: nowSec - (400 - i) * 300, c: 100 * (1.0004 ** i) }));
const falling = Array.from({ length: 400 }, (_, i) => ({ t: nowSec - (400 - i) * 300, c: 100 * (0.9996 ** i) }));
const flat = Array.from({ length: 400 }, (_, i) => ({ t: nowSec - (400 - i) * 300, c: 100 }));

assert.ok(scoreSymbol(rising, 100, nowSec).score > 0, 'rising series scores positive');
assert.ok(scoreSymbol(falling, 100, nowSec).score < 0, 'falling series scores negative');
assert.ok(Math.abs(scoreSymbol(flat, 100, nowSec).score) < 1e-9, 'flat series scores zero');

const scored = new Map(UNIVERSE.map((s, i) => [s, { score: 10 - i * 0.4, todayMove: 0.01 }]));
const weights = targetWeights(scored, 0.01);
assert.ok(weights.size <= 9, 'at most eight ranked names plus SPY ballast');
for (const w of weights.values()) assert.ok(w <= 0.180001, `per-name cap holds: ${w}`);
const gross = [...weights.values()].reduce((a, b) => a + b, 0);
assert.ok(gross <= 1.35 + 0.12, `gross cap holds: ${gross}`);
const defensive = targetWeights(scored, -0.01);
const defensiveGross = [...defensive.values()].reduce((a, b) => a + b, 0);
assert.ok(defensiveGross < gross, 'falling tape cuts gross exposure');

const nonce = bindNonce('predicted-stocks-race-01', 'acct', 'agt_x');
assert.match(nonce, /^mf1:[a-z2-7]{40}$/, 'bind nonce shape');
assert.equal(nonce, bindNonce('predicted-stocks-race-01', 'acct', 'agt_x'), 'bind nonce deterministic');
assert.notEqual(nonce, bindNonce('predicted-stocks-race-01', 'acct', 'agt_y'), 'bind nonce agent-bound');

console.log('score.test.mjs: all checks passed');
