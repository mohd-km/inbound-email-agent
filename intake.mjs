import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

export class IntakeError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createIntake({ filename = ':memory:', allowedSenders = [], submit, resultSink, audit = () => {} }) {
  if (typeof submit !== 'function') throw new TypeError('Configure a submit hook');
  const allowed = new Set(allowedSenders.map(sender => sender.trim().toLowerCase()).filter(Boolean));
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS intake (id TEXT PRIMARY KEY, status TEXT NOT NULL)`);
  const claim = db.prepare("INSERT OR IGNORE INTO intake VALUES (?, 'processing')");
  const state = db.prepare('SELECT status FROM intake WHERE id=?');
  const setState = db.prepare('UPDATE intake SET status=? WHERE id=?');
  return {
    close: () => db.close(),
    async accept(payload) {
      if (!payload || typeof payload !== 'object') throw new IntakeError(400, 'Expected a mail object');
      const sender = String(payload.from ?? payload.sender ?? '').trim().toLowerCase();
      if (!allowed.has(sender)) throw new IntakeError(403, 'Sender not on verified allowlist');
      const id = String(payload.messageId ?? '').trim().replace(/^<([^<>]+)>$/, '$1');
      if (id.length > 512 || /[\s<>]/.test(id)) throw new IntakeError(400, 'Invalid messageId');
      const subject = String(payload.subject ?? '(no subject)').trim();
      const text = String(payload.text ?? payload.body ?? '').trim();
      if (id && !claim.run(id).changes) return { status: 'duplicate', previousStatus: state.get(id).status };
      let reply;
      let status;
      try {
        reply = await submit({ id, sender, subject, text });
        status = reply?.status === 'queued' ? 'queued' : 'executed';
        if (id) setState.run(status, id);
      } catch {
        if (id) setState.run('submission-uncertain', id);
        await audit({ id, status: 'submission-uncertain' });
        throw new IntakeError(502, 'Submission failed. Check the queue before resubmitting.');
      }
      await audit({ id, status });
      if (status === 'executed' && resultSink) {
        try { await resultSink({ id, status, reply }); }
        catch {
          await audit({ id, status: 'result-delivery-failed' });
          return { status, reply, delivery: 'failed' };
        }
      }
      return { status, reply };
    }
  };
}

export function createWebhook({ intake, secret, maxBytes = 256 * 1024 }) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 16) {
    throw new Error('Configure WEBHOOK_SECRET with at least 16 bytes');
  }
  const expected = Buffer.from(secret);
  return createServer(async (req, res) => {
    function respond(status, body) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    }
    if (req.method !== 'POST' || req.url.split('?')[0] !== '/inbound') {
      return respond(404, { error: 'POST /inbound' });
    }
    const candidate = Buffer.from(String(req.headers['x-webhook-secret'] ?? ''));
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
      return respond(401, { error: 'Invalid webhook secret' });
    }
    let bytes = 0;
    const chunks = [];
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          res.setHeader('Connection', 'close');
          return respond(413, { error: 'Mail payload exceeds the size limit' });
        }
        chunks.push(chunk);
      }
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return respond(400, { error: 'Invalid JSON' }); }
      const result = await intake.accept(payload);
      return respond(result.status === 'queued' ? 202 : 200, { ok: true, ...result });
    } catch (error) {
      return respond(error instanceof IntakeError ? error.status : 500, {
        ok: false, error: error instanceof IntakeError ? error.message : 'Intake failed'
      });
    }
  });
}

export function authenticatedMailbox({ endpoint, token, taskAddress, request = fetch }) {
  const url = new URL(endpoint);
  const recipient = String(taskAddress ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+$/.test(recipient)) throw new Error('Configure the mailbox task recipient');
  if (url.protocol !== 'https:' || url.username || url.password || !token) {
    throw new Error('Configure an HTTPS mailbox adapter and bearer token');
  }
  return {
    async list(folder) {
      const target = new URL(url);
      target.searchParams.set('folder', folder);
      const response = await request(target, { headers: { authorization: `Bearer ${token}` },
        redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`Mailbox adapter returned HTTP ${response.status}`);
      const messages = await response.json();
      if (!Array.isArray(messages)) throw new Error('Expected an array of messages');
      return messages.filter(message => {
        const to = Array.isArray(message?.to) ? message.to : [message?.to];
        return to.some(address => typeof address === 'string' && address.trim().toLowerCase() === recipient);
      });
    }
  };
}

export async function pollMailbox(mailbox, intake, report = () => {}) {
  const messages = (await Promise.all(['sent', 'inbox'].map(folder => mailbox.list(folder)))).flat();
  const results = [];
  for (const message of messages) {
    if (message?.verified !== true || typeof message.messageId !== 'string' || !message.messageId.trim()) continue;
    try { results.push(await intake.accept(message)); }
    catch (error) {
      if (!(error instanceof IntakeError) || ![400, 403, 502].includes(error.status)) throw error;
      report({ status: error.status, error: error.message });
      if (error.status === 502) results.push({ status: 'submission-uncertain' });
    }
  }
  return results;
}
