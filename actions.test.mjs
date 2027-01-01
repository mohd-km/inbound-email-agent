import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDirectActions, fileHandlers, loadTriggers, parseDirectLines, withDirectActions } from './direct.mjs';
import { splitParts, withAutoBatch } from './batch.mjs';
import { createIntake } from './intake.mjs';

test('parseDirectLines accepts only pure command mail', () => {
  assert.deepEqual(parseDirectLines('', 'task: pay rent\nremind: 5pm call bank\napi lights on'),
    [{ kind: 'task', args: 'pay rent' }, { kind: 'reminder', args: '5pm call bank' }, { kind: 'api', args: 'lights on' }]);
  assert.equal(parseDirectLines('', 'task: pay rent\nwhat do you think about the roadmap'), null);
  assert.equal(parseDirectLines('Weekly summary', ''), null);
  assert.equal(parseDirectLines('', '   '), null);
  assert.deepEqual(parseDirectLines('todo: renew domain', ''), [{ kind: 'task', args: 'renew domain' }]);
});

test('direct actions resolve with zero model calls and never half execute', async () => {
  const saved = [];
  const actions = createDirectActions({ handlers: { task: args => { saved.push(args); return `ok ${args}`; } } });
  let modelCalls = 0;
  const submit = withDirectActions(() => { modelCalls++; return 'model'; }, actions);
  assert.equal(await submit({ subject: 's', text: 'task: one\ntask: two' }), 'ok one\nok two');
  assert.equal(modelCalls, 0);
  assert.equal((await actions.resolve({ text: 'task: one' })).tokensUsed, 0);
  assert.equal(await submit({ subject: 's', text: 'task: three\nplease explain this' }), 'model');
  assert.equal(await submit({ subject: 's', text: 'remind: 5pm' }), 'model');
  assert.deepEqual(saved, ['one', 'two', 'one']);
  assert.equal(modelCalls, 2);
});

test('file handlers write tasks and reminders, and refuse unregistered API triggers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'direct-'));
  const calls = [];
  const handlers = fileHandlers({
    tasksFile: join(dir, 't.jsonl'), remindersFile: join(dir, 'r.jsonl'),
    triggers: { lights: { url: 'https://hooks.example.test/lights' }, plain: { url: 'http://insecure.example.test' } },
    request: async (url, options) => { calls.push([url, JSON.parse(options.body)]); return { ok: true }; }
  });
  assert.match(await handlers.task('buy milk'), /Task saved/);
  assert.match(await handlers.reminder('6pm gym'), /Reminder saved/);
  assert.equal(JSON.parse(readFileSync(join(dir, 't.jsonl'), 'utf8')).task, 'buy milk');
  assert.equal(await handlers.api('lights on'), 'Trigger lights done');
  assert.deepEqual(calls, [['https://hooks.example.test/lights', { input: 'on' }]]);
  await assert.rejects(handlers.api('unknown go'), /No registered trigger/);
  await assert.rejects(handlers.api('plain go'), /No registered trigger/);
});

test('loadTriggers lowercases names and tolerates no file', () => {
  assert.deepEqual(loadTriggers(undefined), {});
  const file = join(mkdtempSync(join(tmpdir(), 'trig-')), 't.json');
  writeFileSync(file, '{"Lights":{"url":"https://x.example.test"}}');
  assert.deepEqual(loadTriggers(file), { lights: { url: 'https://x.example.test' } });
});

test('splitParts reads numbered and bulleted items with context', () => {
  const { preamble, parts } = splitParts('Hi, for project bridge:\n1. Summarise the build\n   include failures\n2) Draft the release note\n- Check dependencies');
  assert.equal(preamble, 'Hi, for project bridge:');
  assert.deepEqual(parts, ['Summarise the build\ninclude failures', 'Draft the release note', 'Check dependencies']);
  assert.deepEqual(splitParts('no list here').parts, []);
});

test('auto batch runs parts in parallel within the limit and keeps order', async () => {
  let running = 0;
  let peak = 0;
  const seen = [];
  const submit = withAutoBatch(async mail => {
    running++; peak = Math.max(peak, running); seen.push(mail.id);
    await new Promise(resolve => setTimeout(resolve, 20 - seen.length));
    running--;
    return `done ${mail.text}`;
  }, { maxParallel: 2 });
  const reply = await submit({ id: 'm1', text: 'Context\n1. a\n2. b\n3. c\n4. d' });
  assert.equal(peak, 2);
  assert.equal(reply, ['Part 1: done Context\n\na', 'Part 2: done Context\n\nb', 'Part 3: done Context\n\nc', 'Part 4: done Context\n\nd'].join('\n'));
  assert.deepEqual([...seen].sort(), ['m1#1', 'm1#2', 'm1#3', 'm1#4']);
});

test('auto batch reports one failed part, throws when all fail, and passes single mails through', async () => {
  const partial = withAutoBatch(async mail => { if (mail.text === 'b') throw new Error('x'); return 'ok'; });
  assert.equal(await partial({ id: 'm', text: '1. a\n2. b' }), 'Part 1: ok\nPart 2: failed, send this part again on its own');
  const broken = withAutoBatch(async () => { throw new Error('down'); });
  await assert.rejects(broken({ id: 'm', text: '1. a\n2. b' }), /down/);
  const single = withAutoBatch(async mail => `single ${mail.text}`);
  assert.equal(await single({ id: 'm', text: '1. only one' }), 'single 1. only one');
  const queued = withAutoBatch(async mail => ({ status: 'queued', jobId: mail.id }));
  assert.deepEqual(await queued({ id: 'q', text: '1. a\n2. b' }), { status: 'queued', jobId: 'q#1,q#2' });
  assert.throws(() => withAutoBatch(null), /submit/);
});

test('full stack: verified mail is direct, batched, or model-handled, with per-part dedupe', async () => {
  const sender = 'owner@example.test';
  const modelTexts = [];
  const actions = createDirectActions({ handlers: { task: args => `saved ${args}` } });
  const submit = withDirectActions(withAutoBatch(async mail => { modelTexts.push(mail.text); return 'ok'; }), actions);
  const intake = createIntake({ allowedSenders: [sender], submit });
  try {
    assert.equal((await intake.accept({ from: sender, messageId: 'a@x', text: 'task: pay rent' })).reply, 'saved pay rent');
    assert.equal(modelTexts.length, 0);
    const batched = await intake.accept({ from: sender, messageId: 'b@x', text: '1. one\n2. two' });
    assert.equal(batched.status, 'executed');
    assert.equal(modelTexts.length, 2);
    assert.equal((await intake.accept({ from: sender, messageId: 'b@x', text: '1. one\n2. two' })).status, 'duplicate');
    assert.equal(modelTexts.length, 2);
    await assert.rejects(intake.accept({ from: 'intruder@example.test', messageId: 'c@x', text: 'task: x' }), /allowlist/);
  } finally { intake.close(); }
});
