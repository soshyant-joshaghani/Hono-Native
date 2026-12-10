# Deployment

Production is Docker Compose from `compose.yml`, started on a VM through `__ctrl__` or locally for a smoke test.

```bat
__ctrl__\hono-native-ctrl.bat prod start
__ctrl__\hono-native-ctrl.bat prod stop
```

`prod start` runs `docker compose -f compose.yml up -d --build`. The backend image builds `backend/contracts` and the Hono app; the worker runs the same image with `node backend/dist/worker/worker.js`. The frontend image builds the SvelteKit site. Traefik lives in `compose.traefik.yml`, which `compose.yml` includes.

## Before the first deploy

Set these in `.env` on the server:

| Variable | Value |
|----------|-------|
| `DOMAIN` | The domain your DNS records point at, such as `example.com`. Every URL and CORS origin follows it |
| `ACME_EMAIL` | Where Let's Encrypt writes if a certificate cannot be renewed |
| `SECRET_KEY` | At least 32 random characters: `python -c "import secrets; print(secrets.token_urlsafe(32))"` |
| `FIRST_SUPERUSER_PASSWORD` | Your own |
| `POSTGRES_PASSWORD` | Your own |

Compose refuses to start without `DOMAIN` and `ACME_EMAIL`, and the API refuses to start with the example `SECRET_KEY` or superuser password. Add DNS A records for `@` and `api` pointing at the VM. Keep Redis and the worker: jobs are part of the full stack.

These are optional:

| Variable | Default | Effect |
|----------|---------|--------|
| `EXPOSE_API_DOCS` | `false` | Publish `/docs`, `/sdoc` and the OpenAPI document |
| `POSTGRES_MAX_POOL_SIZE` | `20` | Database connections per process |
| `POSTGRES_COMMAND_TIMEOUT` | `60` | Seconds before a statement is cancelled; `0` for never |
| `REDIS_MAXMEMORY` | `256mb` | When it is full, cache keys are evicted and queued jobs are not |
| `BACKUP_KEEP_DAYS` | `14` | Age at which database dumps are deleted |

## What is public

Ports 80 and 443 only, through Traefik: the website at `https://<DOMAIN>` and the API at `https://api.<DOMAIN>`, both with security headers (HSTS, no content sniffing, no framing). There is no Traefik dashboard, the API docs answer 404, and PostgreSQL and Redis are reachable only inside the compose network.

## Database console

Adminer does not run with the stack. Start it on the VM when you need it:

```bash
docker compose --profile admin up -d adminer
```

It listens only on the VM's own `127.0.0.1:8081`. Tunnel to it from your machine, open http://localhost:8081 and log in with server `db` and the Postgres values from `.env`:

```bash
ssh -L 8081:127.0.0.1:8081 <user>@<VM IP>
```

Remove it when you are done: `docker compose --profile admin rm -sf adminer`. A deploy also removes one that was left running.

## Backups

The `db-backup` service writes a `pg_dump` into `./backups` when it starts and every 24 hours after that, and deletes dumps older than `BACKUP_KEEP_DAYS`. `docker compose logs db-backup` shows each one, or why it failed.

A dump that stays on the VM is not a backup. Copy them elsewhere, for example from your machine (`<project>` is the last part of `remote_dir` in `__ctrl__/servers.json`):

```bash
scp "<user>@<VM IP>:projects/<project>/backups/*.dump" .
```

To restore one, replacing what is in the database:

```bash
docker compose stop backend worker
docker compose exec -T db sh -c 'pg_restore --clean --if-exists --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < backups/<file>.dump
docker compose start backend worker
```

## Remote operations

`ping`, `setup`, `clone`, `env`, `start`, `stop`, `status`, `update`, `flatten` and `restore-flat` use `__ctrl__/servers.json` and key material under `__ctrl__/safe/`. The example address and env files are committed. Real keys stay gitignored. See `__ctrl__/README.md`.
