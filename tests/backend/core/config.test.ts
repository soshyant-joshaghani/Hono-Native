import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findEnvFile, loadEnv, loadSettings } from '../../../backend/src/core/config.js';

const local = (env: Record<string, string> = {}) => loadSettings({ ENVIRONMENT: 'local', ...env });

const REAL = {
	SECRET_KEY: 'a-real-secret-of-at-least-32-characters',
	FIRST_SUPERUSER_PASSWORD: 'a-real-password'
};

describe('loadSettings', () => {
	it('uses the contract defaults', () => {
		const s = local();
		expect(s.API_V1_STR).toBe('/api/v1');
		expect(s.APP_HOST).toBe('0.0.0.0');
		expect(s.APP_PORT).toBe(8000);
		expect(s.ACCESS_TOKEN_EXPIRE_MINUTES).toBe(11520);
		expect(s.FRONTEND_HOST).toBe('http://dashboard.localhost');
		expect(s.REDIS_HOST).toBe('localhost');
		expect(s.REDIS_PORT).toBe(6379);
		expect(s.POSTGRES_PORT).toBe(5432);
		expect(s.POSTGRES_MAX_POOL_SIZE).toBe(20);
		expect(s.POSTGRES_COMMAND_TIMEOUT).toBe(60);
	});

	it('is production when ENVIRONMENT is unset', () => {
		expect(loadSettings(REAL).ENVIRONMENT).toBe('production');
		expect(() => loadSettings({})).toThrow(/SECRET_KEY/);
	});

	it('reads the pool size and the statement timeout (0 for none)', () => {
		const s = local({ POSTGRES_MAX_POOL_SIZE: '5', POSTGRES_COMMAND_TIMEOUT: '0' });
		expect(s.POSTGRES_MAX_POOL_SIZE).toBe(5);
		expect(s.POSTGRES_COMMAND_TIMEOUT).toBe(0);
		expect(() => local({ POSTGRES_MAX_POOL_SIZE: '0' })).toThrow();
	});

	it('serves the API docs in local, elsewhere only with EXPOSE_API_DOCS=true', () => {
		expect(local().apiDocs).toBe(true);
		expect(loadSettings(REAL).apiDocs).toBe(false);
		expect(loadSettings({ ...REAL, ENVIRONMENT: 'staging', EXPOSE_API_DOCS: 'false' }).apiDocs).toBe(false);
		expect(loadSettings({ ...REAL, EXPOSE_API_DOCS: 'true' }).apiDocs).toBe(true);
	});

	it('reads APP_PORT and treats empty values as unset', () => {
		expect(local({ APP_PORT: '8102', REDIS_PASSWORD: '', POSTGRES_PORT: '' }).APP_PORT).toBe(8102);
		expect(local({ POSTGRES_PORT: '' }).POSTGRES_PORT).toBe(5432);
	});

	it('encodes the database password into the connection URL', () => {
		const s = local({
			POSTGRES_USER: 'postgres',
			POSTGRES_PASSWORD: 'PG@1234',
			POSTGRES_SERVER: 'localhost',
			POSTGRES_PORT: '5432',
			POSTGRES_DB: 'app'
		});
		expect(s.databaseUrl).toBe('postgresql://postgres:PG%401234@localhost:5432/app');
	});

	it('builds the Redis URL with an optional password', () => {
		expect(local({ REDIS_HOST: 'redis', REDIS_DB: '2' }).redisUrl).toBe('redis://redis:6379/2');
		expect(local({ REDIS_PASSWORD: 'p@ss' }).redisUrl).toBe('redis://:p%40ss@localhost:6379/0');
	});

	it('merges BACKEND_CORS_ORIGINS (comma or JSON list) with FRONTEND_HOST', () => {
		const csv = local({
			BACKEND_CORS_ORIGINS: 'http://a.test/, http://b.test',
			FRONTEND_HOST: 'http://dashboard.test/'
		});
		expect(csv.corsOrigins).toEqual(['http://a.test', 'http://b.test', 'http://dashboard.test']);
		const json = local({ BACKEND_CORS_ORIGINS: '["http://a.test"]', FRONTEND_HOST: 'http://a.test' });
		expect(json.corsOrigins).toEqual(['http://a.test']);
	});

	it.each(['changethis', 'change-me', 'local-dev-only-replace-with-secrets-token-urlsafe-32', 'x'.repeat(31)])(
		'refuses SECRET_KEY %s outside local',
		(SECRET_KEY) => {
			expect(() => loadSettings({ ...REAL, SECRET_KEY })).toThrow(/SECRET_KEY/);
			expect(() => loadSettings({ ...REAL, ENVIRONMENT: 'staging', SECRET_KEY })).toThrow(/SECRET_KEY/);
			expect(() => local({ SECRET_KEY })).not.toThrow();
		}
	);

	it.each(['changethis', 'change-me', 'Admin@1234'])(
		'refuses the superuser password %s outside local',
		(FIRST_SUPERUSER_PASSWORD) => {
			expect(() => loadSettings({ ...REAL, FIRST_SUPERUSER_PASSWORD })).toThrow(/FIRST_SUPERUSER_PASSWORD/);
			expect(() => local({ FIRST_SUPERUSER_PASSWORD })).not.toThrow();
		}
	);
});

describe('.env lookup', () => {
	it('finds .env in ., .. and ../.. from the working directory; the environment wins', () => {
		const root = mkdtempSync(join(tmpdir(), 'hono-env-'));
		const deep = join(root, 'a', 'b');
		mkdirSync(deep, { recursive: true });
		expect(findEnvFile(deep)).toBeNull();

		writeFileSync(join(root, '.env'), 'APP_PORT=9001\nSECRET_KEY=from-file\nEMPTY=\n');
		expect(findEnvFile(deep)).toBe(join(root, '.env'));
		expect(findEnvFile(join(root, 'a'))).toBe(join(root, '.env'));
		expect(findEnvFile(root)).toBe(join(root, '.env'));

		const env = loadEnv({ SECRET_KEY: 'from-process' }, findEnvFile(deep));
		expect(env.APP_PORT).toBe('9001');
		expect(env.SECRET_KEY).toBe('from-process');
		expect('EMPTY' in env).toBe(false);
	});
});
