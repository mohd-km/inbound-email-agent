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

## Connecting with sibling tools

- For [Discord Agent](https://github.com/mohd-km/discord-agent), wire `resultSink` to an argument-array subprocess call such as `execFile('node', ['src/daemon.cjs', '--mirror', 'operations', 'mail', safeSummary], { cwd: discordRepo })`. Enable the operations/mail room first.
- For [Memory Hub](https://github.com/mohd-km/memory-hub), use `hub-track start "Process verified email task"` and `hub-track done "$id"` in the queue adapter. Record only task metadata and leave the email text and reply in the intake system.
- For [Finance Tracker](https://github.com/mohd-km/finance-tracker), route verified owner requests about spending to your queue, and keep bank alerts on the tracker's separate deterministic feed. A trusted mail adapter can pass bank-alert objects to `new FinanceStore(financeRepo).ingestEmails(messages)` from the tracker's `src/store.mjs`. Do not dispatch bank-alert bodies as agent commands.

## License

MIT
