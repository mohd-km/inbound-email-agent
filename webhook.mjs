import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { authenticatedMailbox, createIntake, createWebhook, pollMailbox } from './intake.mjs';
import { createDirectActions, fileHandlers, loadTriggers, withDirectActions } from './direct.mjs';
import { withAutoBatch } from './batch.mjs';

try { process.loadEnvFile(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const port = Number(process.env.PORT ?? 4176);
const host = process.env.HOST ?? '127.0.0.1';
const data = process.env.DATA_DIR ?? 'data';
const agentCli = process.env.AGENT_CLI ?? 'claude';
const polling = process.argv.includes('--poll-once');
if (!polling && Buffer.byteLength(process.env.WEBHOOK_SECRET ?? '') < 16) {
  throw new Error('Configure WEBHOOK_SECRET with at least 16 bytes');
}

mkdirSync(data, { recursive: true, mode: 0o700 });
const intake = createIntake({
  filename: join(data, 'intake.sqlite'),
  allowedSenders: (process.env.ALLOWED_SENDERS ?? '').split(','),
  audit: entry => appendFileSync(join(data, 'audit.jsonl'),
    JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 }),
  submit: buildSubmit()
});

function buildSubmit() {
  const model = ({ subject, text }) => runAgent(`Execute this verified owner email instruction and return a concise structured answer. Do not write email content into long-term memory.\nSubject: ${subject}\nBody:\n${text}`);
  let submit = model;
  if (process.env.AUTO_BATCH !== '0') submit = withAutoBatch(submit, { maxParallel: Number(process.env.BATCH_MAX_PARALLEL) || 4 });
  if (process.env.DIRECT_ACTIONS !== '0') {
    const handlers = fileHandlers({
      tasksFile: join(data, 'tasks.jsonl'), remindersFile: join(data, 'reminders.jsonl'),
      triggers: loadTriggers(process.env.ACTION_TRIGGERS_FILE)
    });
    submit = withDirectActions(submit, createDirectActions({ handlers }));
  }
  return submit;
}

function runAgent(prompt) {
  return new Promise((resolve, reject) => {
    const args = agentCli === 'codex' ? ['exec', '-'] : ['-p', prompt];
    const signal = AbortSignal.timeout(120_000);
    const child = spawn(agentCli, args, { stdio: ['pipe', 'pipe', 'ignore'], signal });
    let out = '';
    child.stdin.on('error', () => {});
    child.stdin.end(agentCli === 'codex' ? prompt : undefined);
    child.stdout.on('data', chunk => {
      out += chunk;
      if (out.length > 1024 * 1024) {
        child.kill('SIGKILL');
        reject(new Error('CLI output exceeded the limit'));
      }
    });
    child.on('error', reject);
    child.on('close', code => code === 0 && out.trim() ? resolve(out.trim()) : reject(new Error('CLI failed')));
  });
}

if (polling) {
  try {
    const mailbox = authenticatedMailbox({ endpoint: process.env.MAILBOX_ENDPOINT, token: process.env.MAILBOX_TOKEN, taskAddress: process.env.MAILBOX_TASK_ADDRESS });
    const results = await pollMailbox(mailbox, intake, entry => console.error(JSON.stringify(entry)));
    console.log(JSON.stringify({ processed: results.length }));
    if (results.some(result => result.status === 'submission-uncertain')) process.exitCode = 1;
  } finally { intake.close(); }
} else {
  createWebhook({ intake, secret: process.env.WEBHOOK_SECRET }).listen(port, host, () => {
    console.log(`Listening on ${host}:${port}/inbound`);
  });
}
