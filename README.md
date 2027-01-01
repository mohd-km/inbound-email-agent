# Inbound Email Agent

The [Digital Brain Architecture showcase](https://mail.mohammed-km.in/) previews verified email intake and delivery to Discord `#memory`.

A standalone, single-owner email-to-agent bridge. It accepts authenticated webhook requests or polls an authenticated mailbox adapter, checks the sender allowlist and hands authorized instructions to a local job queue or coding CLI.

[Try the demo](https://mail.mohammed-km.in)

![Inbound Email Agent preview](docs/screenshot-desktop.png)

## Run locally

Requires Node.js 22.13 or newer. The test suite runs without credentials.

```sh
git clone https://github.com/mohd-km/inbound-email-agent.git
cd inbound-email-agent
npm test
npm run demo
```

`npm run demo` starts the local interactive console (`node server.mjs`) at `http://127.0.0.1:4176`.

To run the production intake bridge:

```sh
npm run setup
npm start
```

The webhook server (`npm start`, `node webhook.mjs`) listens on `127.0.0.1:4176` by default. Webhook mode requires a random `WEBHOOK_SECRET` of at least 16 bytes and your exact `ALLOWED_SENDERS`. Configure your verified mail relay to send `POST /inbound` with the `x-webhook-secret` header and a JSON object such as:

```json
{"from":"owner@example.test","messageId":"unique-id@example.test","subject":"Project status","text":"Summarize the status."}
```

The mail relay must verify sender identity before attaching the shared secret. Use TLS at the reverse proxy for remote traffic. The bridge rejects unauthenticated requests before reading the body. It records processing statuses in `data/audit.jsonl`. A stable `messageId` enables deduplication in local SQLite. Keep that ID consistent between webhook and mailbox events.

## Poll a mailbox

Set `MAILBOX_ENDPOINT` to an HTTPS endpoint operated by your mail provider adapter, `MAILBOX_TOKEN` to its bearer token and `MAILBOX_TASK_ADDRESS` to the dedicated address that receives tasks. Run `npm start -- --poll-once` from your scheduler. Polling mode does not require `WEBHOOK_SECRET` (it authenticates with `MAILBOX_TOKEN` instead). The adapter receives separate `?folder=sent` and `?folder=inbox` reads. Each response is an array of recent messages with `messageId`, `from`, `to` (an address or address array), `subject`, `text`, and `verified: true` for sender identities the adapter has actually verified. The poller filters by task address, skips unverified mail and deduplicates messages between folders. Limit your adapter's lookback to the intended task interval.

## Queue and result hooks

Use `createIntake`, `createWebhook` and `pollMailbox` from `intake.mjs` in a trusted host. Provide `submit({ id, sender, subject, text })` to run a task or return `{ status: 'queued', jobId }` after durable queue acceptance. The queue owns later result delivery. For immediate work, implement `resultSink({ id, status, reply })`. A submission left uncertain stays deduplicated. Inspect the queue or worker record before manually reissuing it.

## Direct actions in zero tokens

Some mail is already a command. If every line of a verified mail starts with `task`, `remind` or `api`, the bridge handles it itself and never calls a model:

```text
task: renew the domain
remind: 6pm call the bank
api lights on
```

Tasks and reminders are appended to `data/tasks.jsonl` and `data/reminders.jsonl` for your own scheduler to read. `api <name> <text>` calls a trigger you registered in a JSON file (see Configuration). An unregistered name is refused. If any line needs judgement, nothing runs directly and the whole mail goes to your agent, so a mixed mail is never half executed.

## Auto-parallel batching

A verified mail with several numbered or bulleted requests is split into parts. The parts run in parallel, up to `BATCH_MAX_PARALLEL` at a time, and you get one reply with `Part 1`, `Part 2` and so on in order. Text before the first item is shared as context with every part. Each part has its own deduplication id (`<messageId>#1`), so a retried mail never runs a part twice. If one part fails, the reply says which one to resend.

```js
import { createIntake } from './intake.mjs';
import { createDirectActions, fileHandlers, withDirectActions } from './direct.mjs';
import { withAutoBatch } from './batch.mjs';

const handlers = fileHandlers({ tasksFile: 'data/tasks.jsonl', remindersFile: 'data/reminders.jsonl' });
const submit = withDirectActions(withAutoBatch(runMyAgent, { maxParallel: 4 }), createDirectActions({ handlers }));
const intake = createIntake({ allowedSenders: ['you@example.com'], submit });
```

Both layers sit after sender verification. Unverified or unlisted senders never reach them.

## Configuration

Copy `.env.example` to `.env` (or run `npm run setup`). Everything except the webhook secret and your sender list has a default.

| Variable | Default | Purpose |
| --- | --- | --- |
| `ALLOWED_SENDERS` | none | Comma-separated list of addresses allowed to start work. |
| `WEBHOOK_SECRET` | none | Shared secret of at least 16 bytes. Needed for webhook mode. |
| `PORT`, `HOST` | 4176, `127.0.0.1` | Where the webhook server listens. |
| `DATA_DIR` | `./data` | Intake database, audit log, tasks and reminders. |
| `AGENT_CLI` | `claude` | Local coding CLI used for mail that needs a model. |
| `DIRECT_ACTIONS` | on | Set to 0 to send every mail to the agent. |
| `ACTION_TRIGGERS_FILE` | none | JSON file of API triggers, for example `{ "lights": { "url": "https://hooks.example.com/lights" } }`. HTTPS only. |
| `AUTO_BATCH` | on | Set to 0 to run multi-part mail as one request. |
| `BATCH_MAX_PARALLEL` | 4 | Most parts that run at the same time. |
| `MAILBOX_ENDPOINT`, `MAILBOX_TOKEN`, `MAILBOX_TASK_ADDRESS` | none | Only for `--poll-once` mailbox polling. |

## Standalone, or paired

Inbound Email Agent runs alone. Point your mail relay at it, list your address, and verified mail reaches your local agent with an audit trail and no other service. Each pairing is optional:

| Pair it with | What you gain |
| --- | --- |
| [Discord Agent](https://github.com/mohd-km/discord-agent) | Mirror a result summary into a project room through `resultSink`. |
| [Memory Hub](https://github.com/mohd-km/memory-hub) | Track each mail task with `hub-track`. Only task metadata, never the mail text. |
| [Finance Tracker](https://github.com/mohd-km/finance-tracker) | Bank alerts go to the tracker's deterministic feed, never to the agent. |
| [Agent Intent Router](https://github.com/mohd-km/agent-intent-router) | Decide which agent or department should take a mail before `submit` runs. |

## Connecting with sibling tools

- For [Discord Agent](https://github.com/mohd-km/discord-agent), wire `resultSink` to an argument-array subprocess call such as `execFile('node', ['src/daemon.cjs', '--mirror', 'operations', 'mail', safeSummary], { cwd: discordRepo })`. Enable the operations/mail room first.
- For [Memory Hub](https://github.com/mohd-km/memory-hub), use `hub-track start "Process verified email task"` and `hub-track done "$id"` in the queue adapter. Record only task metadata and leave the email text and reply in the intake system.
- For [Finance Tracker](https://github.com/mohd-km/finance-tracker), route verified owner requests about spending to your queue, and keep bank alerts on the tracker's separate deterministic feed. A trusted mail adapter can pass bank-alert objects to `new FinanceStore(financeRepo).ingestEmails(messages)` from the tracker's `src/store.mjs`. Do not dispatch bank-alert bodies as agent commands.

## License

MIT
