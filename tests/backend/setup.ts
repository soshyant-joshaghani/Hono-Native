import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { AppDatabase } from '../../backend/src/core/db.js';
import { setDbForTests } from '../../backend/src/core/db.js';
import { applyMigrations, migrationsFolder } from '../../backend/src/db/migrate.js';
import * as schema from '../../backend/src/db/schema.js';
import { migrationSession } from './pglite.js';

// One in-memory Postgres (PGlite) per test file, built from the real SQL migrations.
// Redis is off (REDIS_DISABLED=1, see backend/vitest.config.ts), so cache calls are no-ops.
const client = new PGlite();
await applyMigrations(migrationSession(client), migrationsFolder(), true);
setDbForTests(drizzle(client, { schema }) as unknown as AppDatabase);
