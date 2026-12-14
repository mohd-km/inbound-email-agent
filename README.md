# Inbound Email Agent

A single-owner verified email-to-agent bridge that lets you email tasks or forwarded threads to your own agent address, checks sender identity against a strict allowlist, runs your local coding CLI, and logs every decision to a local audit trail.

Unverified senders are rejected at the gate with HTTP 403 before any model or tool ever sees the payload, and verified emails execute without polluting long-term memory.

This standalone MIT-licensed edition is adapted from the inbound email front door behind my [Digital Brain](https://brain.mohammed-km.in) setup (alongside [Telegram Agent](https://telegram.mohammed-km.in), [Call Agent](https://call.mohammed-km.in), [Live Voice Assistant](https://talk.mohammed-km.in), and [MCP Connector Hub](https://mcp.mohammed-km.in)), with personal addresses and private routing removed so anyone can run it locally with zero package dependencies.

[Try the demo](https://mail.mohammed-km.in) · [Mohammed KM Projects](https://www.mohammed-km.in/projects)

![Inbound Email Agent preview](docs/screenshot-desktop.png)

## How it works

```mermaid
flowchart LR
  E[Incoming Email Webhook] --> G{Verified Owner Allowlist + Secret?}
  G -->|No| B[HTTP 403 Blocked + Audit Log]
  G -->|Yes| A[Local Coding CLI: claude / codex / gemini]
  A --> R[Structured Reply + Audit Trail]
```

## What is inside

- **Verified Webhook Server (`webhook.mjs`):** Accepts inbound email webhook JSON (`POST /inbound`), enforces `ALLOWED_SENDERS` and `x-webhook-secret`, blocks strangers with HTTP 403, dispatches verified requests to your local coding CLI, and appends every event to `data/audit.jsonl`.
- **Interactive Console (`server.mjs` + `public/`):** Test verified owner tasks, forwarded action items, and unverified prompt-injection emails inside the browser and inspect the live security gate and audit log.
- **Setup Wizard (`setup.mjs`):** Interactive `npm run setup` script to configure your verified sender addresses, webhook secret, and preferred CLI agent.

## Run locally in 30 seconds

Zero build step and zero npm dependencies (Node 18+):

```bash
git clone https://github.com/mohd-km/inbound-email-agent.git
cd inbound-email-agent
npm run demo
```

Then open `http://127.0.0.1:4176` in your browser.

To configure your verified sender list and start the live webhook server:

```bash
npm run setup
npm start
```

## License

MIT
