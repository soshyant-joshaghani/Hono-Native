import type { PGlite } from '@electric-sql/pglite';
import type { MigrationSession } from '../../backend/src/db/migrate.js';

/** A PGlite database as the session the migration runner works on. */
export function migrationSession(client: PGlite): MigrationSession {
	return {
		query: async (statement, params) =>
			(await client.query<Record<string, unknown>>(statement, params)).rows,
		exec: (script) => client.exec(script)
	};
}
