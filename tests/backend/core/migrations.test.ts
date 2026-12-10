import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations, checksum, migrationsFolder } from '../../../backend/src/db/migrate.js';
import { migrationSession } from '../pglite.js';

const migrate = (client: PGlite, folder = migrationsFolder(), isLocal = false) =>
	applyMigrations(migrationSession(client), folder, isLocal);

// The DDL Fast's Alembic revisions 001 and 002 produce (CONTRACT.md, Data).
const FAST_DDL = [
	`CREATE TABLE "user" (email varchar(255) NOT NULL, is_active boolean NOT NULL, is_superuser boolean NOT NULL,
		full_name varchar(255), id uuid NOT NULL, hashed_password varchar NOT NULL, PRIMARY KEY (id))`,
	`CREATE UNIQUE INDEX ix_user_email ON "user" (email)`,
	`CREATE TABLE note (id uuid NOT NULL, title varchar(255) NOT NULL, content varchar(10000) NOT NULL,
		owner_id uuid NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
		PRIMARY KEY (id), FOREIGN KEY (owner_id) REFERENCES "user" (id))`,
	`CREATE INDEX ix_note_owner_id ON note (owner_id)`
];

async function columns(db: PGlite, table: string) {
	const res = await db.query<{ column_name: string; data_type: string; is_nullable: string; len: number | null }>(
		`SELECT column_name, data_type, is_nullable, character_maximum_length AS len
		 FROM information_schema.columns WHERE table_name = $1 ORDER BY column_name`,
		[table]
	);
	return res.rows;
}

describe('SQL migrations', () => {
	it('create the contract tables and indexes', async () => {
		const client = new PGlite();
		await migrate(client);

		expect(await columns(client, 'user')).toEqual([
			{ column_name: 'email', data_type: 'character varying', is_nullable: 'NO', len: 255 },
			{ column_name: 'full_name', data_type: 'character varying', is_nullable: 'YES', len: 255 },
			{ column_name: 'hashed_password', data_type: 'character varying', is_nullable: 'NO', len: null },
			{ column_name: 'id', data_type: 'uuid', is_nullable: 'NO', len: null },
			{ column_name: 'is_active', data_type: 'boolean', is_nullable: 'NO', len: null },
			{ column_name: 'is_superuser', data_type: 'boolean', is_nullable: 'NO', len: null }
		]);
		expect(await columns(client, 'note')).toEqual([
			{ column_name: 'content', data_type: 'character varying', is_nullable: 'NO', len: 10000 },
			{ column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO', len: null },
			{ column_name: 'id', data_type: 'uuid', is_nullable: 'NO', len: null },
			{ column_name: 'owner_id', data_type: 'uuid', is_nullable: 'NO', len: null },
			{ column_name: 'title', data_type: 'character varying', is_nullable: 'NO', len: 255 },
			{ column_name: 'updated_at', data_type: 'timestamp with time zone', is_nullable: 'NO', len: null }
		]);
		const indexes = await client.query<{ indexname: string }>(
			`SELECT indexname FROM pg_indexes WHERE tablename IN ('user', 'note') ORDER BY indexname`
		);
		expect(indexes.rows.map((r) => r.indexname)).toEqual(
			expect.arrayContaining(['ix_note_owner_id', 'ix_user_email'])
		);
		const unique = await client.query<{ indexdef: string }>(
			`SELECT indexdef FROM pg_indexes WHERE indexname = 'ix_user_email'`
		);
		expect(unique.rows[0]?.indexdef).toMatch(/UNIQUE/);
	});

	it('run against a database Fast already built (IF NOT EXISTS)', async () => {
		const client = new PGlite();
		for (const ddl of FAST_DDL) await client.exec(ddl);
		await client.exec(
			`INSERT INTO "user" (id, email, is_active, is_superuser, hashed_password)
			 VALUES ('11111111-1111-4111-8111-111111111111', 'fast@example.com', true, true, 'x')`
		);
		await migrate(client);
		const rows = await client.query(`SELECT email FROM "user"`);
		expect(rows.rows).toEqual([{ email: 'fast@example.com' }]);
	});
});

describe('migration runner', () => {
	let folder: string;
	let client: PGlite;
	let logs: string[];

	const write = (name: string, script: string) => writeFileSync(join(folder, name), script);
	const recorded = async () =>
		(await client.query<{ name: string; checksum: string }>(`SELECT name, checksum FROM schema_migrations ORDER BY name`))
			.rows;
	const exists = async (table: string) =>
		(await client.query<{ found: boolean }>(`SELECT to_regclass($1) IS NOT NULL AS found`, [table])).rows[0]!.found;

	beforeEach(() => {
		folder = mkdtempSync(join(tmpdir(), 'hono-migrations-'));
		client = new PGlite();
		logs = [];
		vi.spyOn(console, 'log').mockImplementation((line: string) => void logs.push(String(line)));
		vi.spyOn(console, 'warn').mockImplementation((line: string) => void logs.push(String(line)));
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await client.close();
		rmSync(folder, { recursive: true, force: true });
	});

	it('checksums ignore a BOM and the kind of line ending', () => {
		const sha = createHash('sha256').update('a\nb\nc\n').digest('hex');
		expect(checksum('a\nb\nc\n')).toBe(sha);
		expect(checksum('\uFEFFa\r\nb\rc\r\n')).toBe(sha);
		expect(checksum('a\nb\nc')).not.toBe(sha);
	});

	it('applies each file once, in name order, and records its checksum', async () => {
		write('0001_more.sql', 'ALTER TABLE thing ADD COLUMN size int;');
		write('0000_init.sql', '\uFEFFCREATE TABLE thing (id int);\r\n--> statement-breakpoint\r\nCREATE TABLE other (id int);\r\n');
		await migrate(client, folder);
		await migrate(client, folder);
		expect(await recorded()).toEqual([
			{ name: '0000_init.sql', checksum: checksum('CREATE TABLE thing (id int);\n--> statement-breakpoint\nCREATE TABLE other (id int);\n') },
			{ name: '0001_more.sql', checksum: checksum('ALTER TABLE thing ADD COLUMN size int;') }
		]);
		expect(logs.filter((line) => line.includes('applying migration'))).toHaveLength(2);
	});

	it('runs each file in its own transaction: a failure keeps the earlier ones and nothing of its own', async () => {
		write('0000_good.sql', 'CREATE TABLE good (id int);');
		write('0001_bad.sql', 'CREATE TABLE half (id int); SELECT * FROM no_such_table;');
		await expect(migrate(client, folder)).rejects.toThrow(/migration 0001_bad\.sql failed/);
		expect(await exists('good')).toBe(true);
		expect(await exists('half')).toBe(false);
		expect((await recorded()).map((row) => row.name)).toEqual(['0000_good.sql']);
	});

	it('refuses a file edited after it ran, before running anything new', async () => {
		write('0000_init.sql', 'CREATE TABLE thing (id int);');
		await migrate(client, folder);
		write('0000_init.sql', 'CREATE TABLE thing (id int, size int);');
		write('0001_next.sql', 'CREATE TABLE next (id int);');
		await expect(migrate(client, folder)).rejects.toThrow(/edited after it ran: 0000_init\.sql/);
		expect(await exists('next')).toBe(false);
	});

	it('only warns about an edited file in local, and does not run it again', async () => {
		write('0000_init.sql', 'CREATE TABLE thing (id int);');
		await migrate(client, folder, true);
		write('0000_init.sql', 'CREATE TABLE edited (id int);');
		write('0001_next.sql', 'CREATE TABLE next (id int);');
		await migrate(client, folder, true);
		expect(logs.some((line) => line.includes('edited after it ran: 0000_init.sql'))).toBe(true);
		expect(await exists('edited')).toBe(false);
		expect(await exists('next')).toBe(true);
	});

	it('warns when an applied file is gone', async () => {
		write('0000_init.sql', 'CREATE TABLE thing (id int);');
		await migrate(client, folder);
		unlinkSync(join(folder, '0000_init.sql'));
		await migrate(client, folder);
		expect(logs.some((line) => line.includes('0000_init.sql ran on this database but its file is gone'))).toBe(true);
	});
});
