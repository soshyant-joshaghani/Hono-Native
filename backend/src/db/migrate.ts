import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { settings } from '../core/config.js';
import { log } from '../core/logger.js';

/** The advisory lock every API instance takes before migrating. Shared by the FoxG backends. */
const MIGRATION_LOCK = 727274001;

/** One database session, as much of it as migrating needs. */
export type MigrationSession = {
	/** One statement, with `$n` parameters. */
	query(statement: string, params?: string[]): Promise<Record<string, unknown>[]>;
	/** A script of any number of statements. */
	exec(script: string): Promise<unknown>;
};

export function migrationsFolder() {
	return resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle');
}

/** SHA-256 of a migration without a BOM and with LF line endings, so every checkout agrees. */
export function checksum(script: string) {
	const text = script.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	return createHash('sha256').update(text).digest('hex');
}

/** Every `*.sql` file of the folder, in name order. */
function readMigrations(folder: string) {
	return readdirSync(folder)
		.filter((name) => name.endsWith('.sql'))
		.sort()
		.map((name) => {
			const script = readFileSync(join(folder, name), 'utf8').replace(/^\uFEFF/, '');
			return { name, script, checksum: checksum(script) };
		});
}

/**
 * Apply every file that is not yet in `schema_migrations`, each in its own transaction. The
 * advisory lock lasts as long as the session, so one instance migrates at a time.
 *
 * A file edited after it ran is an error outside `local` (a warning there): the database never
 * receives the edit, and the code would go on believing it had.
 */
export async function applyMigrations(session: MigrationSession, folder: string, isLocal: boolean) {
	const files = readMigrations(folder);
	// Neither a long migration nor waiting for another instance's may hit a statement timeout.
	await session.exec('SET statement_timeout = 0');
	await session.query(`SELECT pg_advisory_lock(${MIGRATION_LOCK})`);
	await session.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		name text PRIMARY KEY,
		checksum text NOT NULL,
		applied_at timestamptz NOT NULL DEFAULT now()
	)`);
	const rows = await session.query('SELECT name, checksum FROM schema_migrations');
	const applied = new Map(rows.map((row) => [String(row.name), String(row.checksum)]));

	// Every applied file is checked before any new one runs.
	const edited = files.filter((file) => applied.has(file.name) && applied.get(file.name) !== file.checksum);
	if (edited.length > 0) {
		const message = `migration edited after it ran: ${edited.map((file) => file.name).join(', ')}. The database never got the edit; put the change in a new migration`;
		if (!isLocal) throw new Error(message);
		log.warn(`${message}, or reset your local database`);
	}
	for (const name of applied.keys()) {
		if (!files.some((file) => file.name === name)) {
			log.warn(`migration ${name} ran on this database but its file is gone`);
		}
	}

	for (const file of files) {
		if (applied.has(file.name)) continue;
		log.info(`applying migration ${file.name}`);
		await session.exec('BEGIN');
		try {
			await session.exec(file.script);
			await session.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
				file.name,
				file.checksum
			]);
			await session.exec('COMMIT');
		} catch (error) {
			await session.exec('ROLLBACK');
			const reason = error instanceof Error ? error.message : String(error);
			throw new Error(`migration ${file.name} failed: ${reason}`, { cause: error });
		}
	}
}

/** Migrate on a connection of its own: closing it releases the lock even when a file fails. */
export async function migrate() {
	const connection = postgres(settings.databaseUrl, { max: 1, onnotice: () => {} });
	try {
		await applyMigrations(
			{
				query: (statement, params) => connection.unsafe(statement, params),
				exec: (script) => connection.unsafe(script)
			},
			migrationsFolder(),
			settings.ENVIRONMENT === 'local'
		);
	} finally {
		await connection.end({ timeout: 5 });
	}
}
