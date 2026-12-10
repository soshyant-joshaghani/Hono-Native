# Database

PostgreSQL 18. Schema is `backend/src/db/schema.ts`. When the API starts it applies the migrations, then creates `FIRST_SUPERUSER` with `FIRST_SUPERUSER_PASSWORD` when that email is missing.

Tables in the canonical kit: `user` and `note`. They are the tables Fast's Alembic creates ([CONTRACT.md](../../../../CONTRACT.md), Data): same names, column types, nullability, `ix_user_email` (unique) and `ix_note_owner_id`. Ids and timestamps are set by the API, so the columns have no database defaults. `0000_init.sql` is written `IF NOT EXISTS`, so the API can start against a database that Fast, Rust, or .NET already built. A database created by an older Hono-Svelte (with `created_at` on `user`, `ON DELETE cascade`) is not migrated; recreate it.

## Migrations

SQL files in `backend/drizzle/`, applied in name order. `npm run db:migrate -w @hono-svelte/backend` does only that.

- Each file runs once, in its own transaction, under an advisory lock, so two instances cannot migrate at the same time.
- Its SHA-256 is kept in the `schema_migrations` table. **Do not edit a file that has run:** outside `ENVIRONMENT=local` the API then refuses to start; locally it warns and carries on. Put the change in a new file.

Product tables belong to the app module that owns them. Add the Drizzle table, run `npx drizzle-kit generate` in `backend/`, add `IF NOT EXISTS` to the SQL it writes (a hand-written `NNNN_name.sql` runs too), and keep the repository as the only caller of that table.

## Connections

Each process keeps at most `POSTGRES_MAX_POOL_SIZE` connections (20). PostgreSQL cancels a statement that runs longer than `POSTGRES_COMMAND_TIMEOUT` seconds (60; `0` for never). Migrations run without that limit.
