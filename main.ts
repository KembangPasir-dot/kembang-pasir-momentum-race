// Sandbox entrypoint for predicted-stocks-race-01 (Node 22, standard library only).
// The make.fun sandbox is offline with env_secrets: false, so this program does
// exactly one thing: copy the signed bind receipt PREDICTED.json from the
// repository root (/bot) to /output/PREDICTED.json, byte for byte.
// The live trading bot itself runs on the entrant's own machine from
// node/bot.mjs against https://api.predicted.gg; nothing here trades.

import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const SOURCE = join(BOT_DIR, 'PREDICTED.json');
const TARGET = join(OUTPUT_DIR, 'PREDICTED.json');

function fail(message: string): never {
  console.error(`predicted-stocks-race-01 entrypoint: ${message}`);
  process.exit(1);
}

if (!existsSync(SOURCE)) {
  fail(`PREDICTED.json not found at ${SOURCE}`);
}
const size = statSync(SOURCE).size;
if (size === 0 || size > 16384) {
  fail(`PREDICTED.json is ${size} bytes, outside the 1..16384 bind-file cap`);
}

// Create the output directory only when missing and write in place; the
// grader filesystem may be read-only apart from /output itself.
mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(SOURCE, TARGET);
} catch (err) {
  fail(`could not copy PREDICTED.json to ${TARGET}: ${(err as Error).message}`);
}
console.log(`copied PREDICTED.json (${size} bytes) to ${TARGET}`);

// The bind file must carry the agent handle, the resting bind order with its
// mf1:<base32> nonce, and the venue's signed receipt; refuse to hand in a
// file that is missing any of them rather than scoring an invalid entry.
import { readFileSync } from 'node:fs';
const bind = JSON.parse(readFileSync(TARGET, 'utf8'));
if (!bind.handle || !bind.order?.client_order_id || !bind.receipt?.signature) {
  fail('PREDICTED.json is missing handle, bind order nonce, or signed receipt');
}
if (!/^mf1:[a-z2-7]{40}$/.test(bind.order.client_order_id)) {
  fail(`bind nonce ${bind.order.client_order_id} does not match mf1:<40-char base32>`);
}
console.log(`bind verified for @${bind.handle}`);
