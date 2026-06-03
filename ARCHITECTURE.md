# Architecture

## Overview

AskWave uses a single Node.js HTTP service with a browser SPA. The service exposes REST endpoints for session creation, question submission, moderation, analytics, and exports. Real-time updates are delivered through Server-Sent Events (SSE), which is a strong fit for this product because the event stream is server-to-client and votes/questions are submitted over normal POST/PATCH requests.

Current local implementation:

- Runtime: Node.js built-in HTTP server.
- Realtime: SSE per active session.
- Persistence: JSON data file in `data/sessions.json`.
- UI: static HTML/CSS/JS served by the same process.

Production scale implementation:

- Runtime: horizontally scaled Node.js workers.
- Realtime fan-out: Redis Pub/Sub or NATS by session code.
- Persistence: PostgreSQL for sessions/questions/moderation state.
- Fast counters: Redis sorted sets for vote ordering and reaction counts.
- Edge delivery: CDN for static assets.
- Observability: request latency, SSE connection counts, publish-to-render latency, moderation actions, and export jobs.

## Real-Time Flow

1. Audience and presenter clients open `/api/session/:code/events`.
2. The server keeps an SSE connection registered under the session code.
3. A question, vote, reaction, or moderation action changes session state.
4. The server persists the update and broadcasts a `snapshot` event to clients in that session.
5. Audience/projector snapshots omit hidden and pending questions.
6. Presenter snapshots include the full moderation queue.

SSE avoids polling and keeps updates well under the 500ms target in a single-node deployment. In production, each write publishes a compact event to Redis/NATS; every worker subscribed to that session broadcasts to its connected clients.

## 1,000+ Concurrent Users

For 1,000+ users in a session, the critical path is vote throughput and fan-out:

- POST vote requests are idempotent per anonymous client token.
- Vote counts can be stored in Redis sorted sets for O(log n) ranking.
- Fan-out uses one published event per write, not one database read per client.
- Clients receive a compact session snapshot or delta event.
- Static assets are cached by CDN.
- SSE workers can be scaled horizontally because session updates are distributed by pub/sub.

Recommended production deployment:

- 2+ Node.js API instances.
- Redis for pub/sub, rate limiting, dedupe windows, and hot vote counters.
- PostgreSQL for durable 30-day session records.
- Load balancer with sticky connections preferred for SSE, but not required if pub/sub is used.

## Data Model

Session:

- `code`: unique audience join code.
- `password`: salted scrypt hash when a password is enabled.
- `presenterKey`: private random key for presenter-only operations.
- `settings`: anonymous mode, approval mode, slow mode, blocked words, branding, categories.
- `questions`: submitted questions and moderation state.
- `eventEndedAt`: used for 30-day retention cleanup.

Question:

- `text`, `category`, `createdAt`, `updatedAt`.
- `anonymous`: boolean.
- `authorName`: only stored when the question is not anonymous.
- `votes`, `voterTokens`: idempotent vote tracking.
- `reactions`, `reactorTokens`: optional reaction dedupe.
- `status`: `pending`, `visible`, `hidden`, or `answered`.
- `pinned`, `answerText`.

## Moderation Flow

1. Question submission is normalized and length-limited.
2. Blocked words are checked before persistence.
3. Slow mode checks the session and client token/IP bucket.
4. If approval is required, the question is stored as `pending`.
5. Presenter can approve, hide, unhide, pin, unpin, answer, or reopen.
6. Audience and projector views only receive `visible` and `answered` questions.

This keeps the presenter queue complete while preventing unapproved or hidden content from appearing publicly.

## Anonymity Guarantees

Anonymous questions are stored without an author name. Presenter snapshots show `Anonymous`; they do not receive any IP address, client token, or hidden identity field for anonymous questions.

For production, the same rule should be enforced at the database schema and logging layer:

- Do not store user identifiers on anonymous question rows.
- Do not include client tokens in presenter APIs.
- Keep rate-limit identifiers in short-lived Redis keys, separate from persisted question data.
- Scrub request logs for question text and client identifiers.

## Persistence and Retention

The local build persists sessions to `data/sessions.json`. When the service loads, it purges sessions where `eventEndedAt` is older than 30 days.

Production should use:

- PostgreSQL row-level retention metadata.
- A daily cleanup job.
- Backups with matching retention policy.
- Optional export archiving before deletion.

## Security

- Passwords are salted and hashed using `scrypt`.
- Presenter operations require `X-Presenter-Key`.
- Inputs are length-limited and escaped before display.
- CSV fields are escaped.
- PDF export escapes text content.
- Request bodies are capped to prevent oversized payload abuse.

Production additions:

- HTTPS only.
- CSRF protection or same-site auth cookies for presenter sessions.
- Structured audit log for moderation actions.
- WAF/rate limits at the edge.
- Tenant isolation for enterprise events.

## Export Flow

Presenters can export:

- CSV report with session metadata and all questions.
- PDF report generated server-side using a small dependency-free PDF writer.

Production can move PDF generation to a background job for very large sessions.
