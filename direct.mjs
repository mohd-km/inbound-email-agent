import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Zero-token direct action short-circuit.
 * A verified email that is already a command (task, reminder, registered API trigger)
 * is resolved here, before any model is called. If any line needs judgement, nothing runs
 * and the whole mail falls through to your agent, so a mixed mail is never half executed.
 */
const LINE = /^\s*(task|todo|remind(?:er)?|api)\b\s*(?:[:\-]\s*|\s+)(\S.*)$/i;

export function parseDirectLines(subject = '', text = '') {
  const source = String(text).trim() || String(subject).trim();
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  const commands = [];
  for (const line of lines) {
    const match = LINE.exec(line);
    if (!match) return null;
    const verb = match[1].toLowerCase();
    commands.push({ kind: verb === 'todo' ? 'task' : verb.startsWith('remind') ? 'reminder' : verb, args: match[2].trim() });
  }
  return commands;
}

export function createDirectActions({ handlers = {} } = {}) {
  return {
    async resolve({ subject, text } = {}) {
      const commands = parseDirectLines(subject, text);
      if (!commands) return { handled: false };
      for (const { kind } of commands) {
        if (typeof handlers[kind] !== 'function') return { handled: false };
      }
      const replies = [];
      for (const { kind, args } of commands) replies.push(String(await handlers[kind](args) ?? 'Done.'));
      return { handled: true, actions: commands.map(command => command.kind), reply: replies.join('\n'), tokensUsed: 0 };
    }
  };
}

/** Wrap a submit hook so direct commands never reach the model. */
export function withDirectActions(submit, actions) {
  return async mail => {
    const result = await actions.resolve(mail);
    return result.handled ? result.reply : submit(mail);
  };
}

function appendLine(file, entry) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
}

/**
 * Default handlers: tasks and reminders go to local JSONL files your scheduler can read,
 * and `api <name> <text>` calls a trigger you registered in a JSON file of the form
 * { "name": { "url": "https://...", "method": "POST" } }. Unregistered names are refused.
 */
export function fileHandlers({ tasksFile, remindersFile, triggers = {}, request = fetch } = {}) {
  const handlers = {};
  if (tasksFile) handlers.task = args => { appendLine(tasksFile, { task: args }); return `Task saved: ${args}`; };
  if (remindersFile) handlers.reminder = args => { appendLine(remindersFile, { reminder: args }); return `Reminder saved: ${args}`; };
  if (Object.keys(triggers).length) {
    handlers.api = async args => {
      const [name, ...rest] = args.split(/\s+/);
      const trigger = triggers[name.toLowerCase()];
      if (!trigger || !/^https:\/\//.test(trigger.url ?? '')) throw new Error(`No registered trigger named '${name}'`);
      const response = await request(trigger.url, {
        method: trigger.method ?? 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: rest.join(' ') }), redirect: 'error', signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) throw new Error(`Trigger '${name}' returned HTTP ${response.status}`);
      return `Trigger ${name} done`;
    };
  }
  return handlers;
}

export function loadTriggers(file) {
  if (!file) return {};
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return Object.fromEntries(Object.entries(parsed).map(([name, value]) => [name.toLowerCase(), value]));
}
