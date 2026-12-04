import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const root = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(root, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

const port = Number(process.env.PORT || 4176);
const allowed = new Set((process.env.ALLOWED_SENDERS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
const secret = process.env.WEBHOOK_SECRET || '';
const agentCli = process.env.AGENT_CLI || 'claude';

function appendAudit(entry) {
  const dir = path.join(root, 'data');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

function runAgent(prompt) {
  return new Promise(resolve => {
    const args = agentCli === 'codex' ? ['exec', prompt] : ['-p', prompt];
    const child = spawn(agentCli, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { out += c; });
    child.on('error', () => resolve(`Configured CLI "${agentCli}" not found on PATH. Install it or set AGENT_CLI in .env.`));
    child.on('close', code => resolve(out.trim() || `Completed with exit code ${code}.`));
  });
}

http.createServer(async (req, res) => {
  if (req.method !== 'POST' || (req.url || '').split('?')[0] !== '/inbound') {
    res.writeHead(404); res.end('POST /inbound'); return;
  }
  if (secret && req.headers['x-webhook-secret'] !== secret) {
    appendAudit({ status: 'rejected', reason: 'bad_secret' });
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Invalid webhook secret' }));
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let payload;
  try { payload = JSON.parse(raw || '{}'); } catch { res.writeHead(400); res.end('Invalid JSON'); return; }

  const sender = String(payload.from || payload.sender || '').toLowerCase().trim();
  const subject = String(payload.subject || '(no subject)').trim();
  const text = String(payload.text || payload.body || '').trim();

  if (!allowed.has(sender)) {
    appendAudit({ status: 'blocked', sender, subject, reason: 'sender_not_verified' });
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, blocked: true, reason: 'Sender not on verified allowlist' }));
    return;
  }

  const prompt = `Execute this verified owner email instruction and return a concise structured answer. Do not write email content into long-term memory.\nSubject: ${subject}\nBody:\n${text}`;
  const reply = await runAgent(prompt);
  appendAudit({ status: 'executed', sender, subject, cli: agentCli });
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, sender, subject, reply }));
}).listen(port, '127.0.0.1', () => {
  console.log(`Inbound Email Agent webhook listening on http://127.0.0.1:${port}/inbound`);
});
