import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { authenticatedMailbox, createIntake, createWebhook, pollMailbox } from './intake.mjs';
const secret = 'fixture-auth-token';
const sender = 'owner@example.test';

test('webhook authenticates before JSON processing, then enforces the sender list', async t => {
  let calls = 0;
  const intake = createIntake({ allowedSenders: [sender], submit: () => ++calls });
  assert.throws(() => createWebhook({ intake }), /WEBHOOK_SECRET/);
  const server = createWebhook({ intake, secret, maxBytes: 120 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); intake.close(); });
  const url = `http://127.0.0.1:${server.address().port}/inbound`;
  const post = (body, key = secret) => fetch(url, { method: 'POST', headers: { 'x-webhook-secret': key }, body });
  assert.equal((await post('invalid', 'bad')).status, 401);
  assert.equal((await post('invalid')).status, 400);
  assert.equal((await post('x'.repeat(121))).status, 413);
  assert.equal((await post(JSON.stringify({ from: 'other@example.test' }))).status, 403);
  const payload = JSON.stringify({ from: sender, messageId: '<one@example.test>', text: 'status' });
  assert.equal((await (await post(payload)).json()).status, 'executed');
  assert.equal((await (await post(payload)).json()).status, 'duplicate');
  assert.equal(calls, 1);
});

test('authenticated Sent and Inbox adapter deduplicates and skips unverified mail', async () => {
  const folders = [];
  const mailbox = authenticatedMailbox({ endpoint: 'https://mailbox.example.test/messages', token: secret, taskAddress: 'tasks@example.test',
    request: async (target, options) => {
      assert.equal(options.headers.authorization, 'Bearer ' + secret);
      folders.push(target.searchParams.get('folder'));
      return Response.json([
        { verified: true, messageId: 'message@example.test', from: sender, to: 'tasks@example.test' },
        { verified: false, messageId: 'other@example.test', from: sender, to: 'tasks@example.test' },
        { verified: true, messageId: 'unrelated@example.test', from: sender, to: 'elsewhere@example.test' }
      ]);
    }
  });
  const intake = createIntake({ allowedSenders: [sender], submit: () => ({ status: 'queued' }),
    resultSink() { assert.fail('Jobs queued for later delivery should not reach the immediate sink'); } });
  try {
    assert.deepEqual((await pollMailbox(mailbox, intake)).map(row => row.status), ['queued', 'duplicate']);
    assert.deepEqual(folders, ['sent', 'inbox']);
  } finally { intake.close(); }
});

test('result delivery failure keeps execution deduplicated and leaves an audit event', async () => {
  const events = [];
  const intake = createIntake({ allowedSenders: [sender], submit: () => 'ok',
    resultSink() { throw Error('offline'); }, audit: entry => events.push(entry.status) });
  try {
    const message = { from: sender, messageId: 'message@example.test' };
    assert.deepEqual(await intake.accept(message), { status: 'executed', reply: 'ok', delivery: 'failed' });
    assert.equal((await intake.accept(message)).previousStatus, 'executed');
    assert.deepEqual(events, ['executed', 'result-delivery-failed']);
  } finally { intake.close(); }
});
