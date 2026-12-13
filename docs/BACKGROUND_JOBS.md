# Background jobs

RealChat runs background work on **Graphile Worker**, a job queue that lives in
the main PostgreSQL database (schema `graphile_worker`). No Redis or extra
broker is needed, and jobs are added in the same transaction as the write that
causes them, so a job exists if and only if that write commits.

## Pieces

| Piece | Where |
| --- | --- |
| Task names | `src/server/jobs/queue.ts` (`TASKS`) |
| Enqueue inside a transaction | `enqueue(tx, task, payload, { jobKey, queueName, maxAttempts })` |
| Worker process | `src/worker/index.ts`, started with `npm run worker` |
| Queue schema | `npm run worker:migrate` (also applied automatically when the worker starts) |

## WhatsApp inbound path

Every webhook whose signature verifies is stored in `InboundEvent` before any
processing, so no verified event is lost and any event can be replayed.

* `WHATSAPP_INBOUND_MODE=inline` (default): the request processes the event and
  returns the result, as before. Use while no worker is deployed.
* `WHATSAPP_INBOUND_MODE=queue`: the request stores the event, enqueues
  `whatsapp.inbound` (job key `inbound:<eventId>`) and answers `200` at once.
  The worker processes it, retrying with exponential backoff up to 10 times.
  Each failure is recorded on the event (`status = FAILED`, `lastError`).

Processing is idempotent per provider message id, so retries and Meta's own
redeliveries never create duplicate messages.

## Running

```bash
npm run worker:migrate   # once per database, or let the worker do it
npm run worker           # stateless; run as many replicas as needed
```

`WORKER_CONCURRENCY` (default 10) sets jobs per process. Workers claim jobs with
`SKIP LOCKED`, so replicas scale horizontally. The worker needs the same
environment as the app (`DATABASE_URL`, encryption keys, provider secrets).

## Replaying failed events

```sql
SELECT graphile_worker.add_job('whatsapp.inbound',
  json_build_object('eventId', id), job_key => 'inbound:' || id)
FROM "InboundEvent" WHERE status = 'FAILED';
```
