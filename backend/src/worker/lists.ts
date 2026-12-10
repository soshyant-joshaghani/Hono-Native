import type { Redis } from 'ioredis';
import { DEAD_KEY, QUEUE_KEY, WORKING_KEY } from '../core/queue.js';
import type { Outcome } from './handler.js';

// The Redis side of the job protocol. A job waits in the queue, is moved to the working list when
// claimed, and leaves that list only once it is accounted for, so a worker that dies loses nothing.
// A job can therefore run twice: every task has to be safe to repeat.

/** The newest dead jobs that are kept, so the list cannot grow for ever. */
const DEAD_KEEP = 200;
const CLAIM_TIMEOUT_SECONDS = 5;

/** Take the oldest waiting job, recording the claim in the same command. Null when none came. */
export function claim(redis: Pick<Redis, 'blmove'>) {
	return redis.blmove(QUEUE_KEY, WORKING_KEY, 'RIGHT', 'LEFT', CLAIM_TIMEOUT_SECONDS);
}

/** Account for a claimed job in one transaction, so a crash cannot lose it halfway. */
export async function settle(redis: Pick<Redis, 'multi'>, claimed: string, outcome: Outcome) {
	const transaction = redis.multi();
	if (outcome.kind === 'not-due') transaction.lpush(QUEUE_KEY, claimed);
	if (outcome.kind === 'retry') transaction.lpush(QUEUE_KEY, outcome.payload);
	if (outcome.kind === 'dead') {
		transaction.lpush(DEAD_KEY, outcome.payload).ltrim(DEAD_KEY, 0, DEAD_KEEP - 1);
	}
	await transaction.lrem(WORKING_KEY, 1, claimed).exec();
}

/** Whatever is still in the working list belongs to a worker that is gone: queue it again. */
export async function reclaim(redis: Pick<Redis, 'lmove'>) {
	let moved = 0;
	while ((await redis.lmove(WORKING_KEY, QUEUE_KEY, 'RIGHT', 'LEFT')) !== null) moved += 1;
	return moved;
}
