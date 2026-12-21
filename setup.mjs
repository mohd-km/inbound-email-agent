import { randomBytes } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(res => rl.question(q, a => res(a.trim())));

console.log('\nInbound Email Agent setup\n');
const port = (await ask('Local port [4176]: ')) || '4176';
const senders = (await ask('Verified owner email(s), comma-separated: ')) || 'you@example.com';
const secret = (await ask('Webhook secret [generate]: ')) || randomBytes(32).toString('hex');
if (Buffer.byteLength(secret) < 16) throw new Error('Use a webhook secret of at least 16 bytes');
const cli = (await ask('Local coding CLI (claude, codex, gemini) [claude]: ')) || 'claude';

fs.writeFileSync(path.join(root, '.env'), `PORT=${port}\nALLOWED_SENDERS=${senders}\nWEBHOOK_SECRET=${secret}\nAGENT_CLI=${cli}\n`, { mode: 0o600, flag: 'wx' });
console.log('\nSaved .env. Run `npm run demo` for the interactive console or `npm start` for the webhook server.\n');
rl.close();
