# Background jobs

```text
service enqueue()
    → LPUSH foxg:jobs  {"id","task","args","enqueued_at"}
    → worker BLMOVE foxg:jobs foxg:jobs:working RIGHT LEFT 5   (backend/src/worker)
    → run the task
    → one MULTI: leave foxg:jobs:working, and re-queue or move to foxg:jobs:dead if it failed
```

This is the contract's Redis list protocol ([CONTRACT.md](../../../../CONTRACT.md)). There is no queue library, so a queued job is readable by every FoxG kit except Fast (Fast keeps ARQ).

- **A task must be safe to run twice.** A job is removed only once it is accounted for. One that a dying worker held is queued again when a worker next starts (so is one that a second, live worker is running at that moment).
- A task that fails is retried after 5, 25 and 125 seconds, then kept in `foxg:jobs:dead` (the newest 200). An unknown task or an unreadable payload goes there at once. Look there when something did not happen: `redis-cli lrange foxg:jobs:dead 0 -1`.
- Stopping the worker lets the running job finish.

| Piece | Where |
|-------|-------|
| Enqueue | `backend/src/core/queue.ts` (`jobQueue().enqueue(task, args)`) |
| Worker loop | `backend/src/worker/worker.ts` (reconnects while Redis is down) |
| Claim, settle, reclaim | `backend/src/worker/lists.ts` |
| Retries | `backend/src/worker/handler.ts` |
| Tasks | `backend/src/worker/tasks.ts` (`ping` logs `ping job received: <message>`) |

Local-only route: `POST /api/v1/private/jobs/ping?message=ping` returns `{"job_id", "message"}`. When Redis is down it returns `503 {"detail": "Redis unavailable: ..."}`, which is also what the slim profile gives.

To add a task: register it in `tasks.ts`, and enqueue it from a service after the database write succeeds. Do not add a second queue library. Do not enqueue from a route handler.

Start the worker with `npm run worker -w @hono-svelte/backend` (dev) or `node backend/dist/worker/worker.js` (built image).
