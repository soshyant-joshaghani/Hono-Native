import { Redis } from 'ioredis';
import { setTimeout as sleep } from 'node:timers/promises';
import { settings } from '../core/config.js';
import { log } from '../core/logger.js';
import { QUEUE_KEY } from '../core/queue.js';
import { handlePayload } from './handler.js';
import { claim, reclaim, settle } from './lists.js';

/** Pause after claiming a job that is not due, so waiting retries do not spin the loop. */
const NOT_DUE_PAUSE_MS = 500;

async function main() {
	// Both connections keep retrying while Redis is down.
	const redis = new Redis({
		host: settings.REDIS_HOST,
		port: settings.REDIS_PORT,
		db: settings.REDIS_DB,
		password: settings.REDIS_PASSWORD || undefined,
		maxRetriesPerRequest: null
	});
	// Waiting for a job blocks its connection, so it has one of its own: stopping cuts the wait
	// short, while a job that has started is still finished and accounted for on the other.
	const waiting = redis.duplicate();
	for (const connection of [redis, waiting]) {
		connection.on('error', (error) => log.error('redis error', { error: error.message }));
	}

	let stopping = false;
	const stop = () => {
		stopping = true;
		waiting.disconnect();
	};
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);

	log.info('worker started', { queue: QUEUE_KEY });
	let reclaimed = false;
	while (!stopping) {
		try {
			// At start only: later the working list can hold a job another worker is running right now.
			if (!reclaimed) {
				const count = await reclaim(waiting);
				if (count > 0) log.warn('re-queued jobs a previous worker did not finish', { count });
				reclaimed = true;
			}
			const claimed = await claim(waiting);
			if (claimed === null) continue;
			const outcome = await handlePayload(claimed);
			await settle(redis, claimed, outcome);
			if (outcome.kind === 'not-due') await sleep(NOT_DUE_PAUSE_MS);
		} catch (error) {
			if (stopping) break;
			log.error('redis error, retrying in 2s', {
				error: error instanceof Error ? error.message : 'unknown'
			});
			await sleep(2_000);
		}
	}
	redis.disconnect();
	log.info('worker stopped');
}

await main();
process.exit(0);
