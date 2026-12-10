import type { Redis } from 'ioredis';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEAD_KEY, QUEUE_KEY, WORKING_KEY } from '../../../backend/src/core/queue.js';
import { claim, reclaim, settle } from '../../../backend/src/worker/lists.js';

/** The few list commands the worker uses, in memory. Index 0 is the left end. */
function fakeRedis() {
	const lists = new Map<string, string[]>();
	const list = (key: string) => lists.get(key) ?? lists.set(key, []).get(key)!;
	const move = async (from: string, to: string) => {
		const item = list(from).pop();
		if (item === undefined) return null;
		list(to).unshift(item);
		return item;
	};
	const multi = () => {
		const queued: (() => void)[] = [];
		const transaction = {
			lpush(key: string, value: string) {
				queued.push(() => list(key).unshift(value));
				return transaction;
			},
			ltrim(key: string, start: number, stop: number) {
				queued.push(() => lists.set(key, list(key).slice(start, stop + 1)));
				return transaction;
			},
			lrem(key: string, _count: number, value: string) {
				queued.push(() => {
					const at = list(key).indexOf(value);
					if (at >= 0) list(key).splice(at, 1);
				});
				return transaction;
			},
			async exec() {
				for (const command of queued) command();
				return [];
			}
		};
		return transaction;
	};
	return { list, redis: { blmove: move, lmove: move, multi } as unknown as Redis };
}

describe('job lists', () => {
	let list: (key: string) => string[];
	let redis: Redis;
	const enqueue = (payload: string) => list(QUEUE_KEY).unshift(payload);

	beforeEach(() => {
		({ list, redis } = fakeRedis());
	});

	it('claims the oldest job and holds it in the working list until it is settled', async () => {
		enqueue('first');
		enqueue('second');
		expect(await claim(redis)).toBe('first');
		expect(list(QUEUE_KEY)).toEqual(['second']);
		expect(list(WORKING_KEY)).toEqual(['first']);
		await settle(redis, 'first', { kind: 'done' });
		expect(list(WORKING_KEY)).toEqual([]);
	});

	it('gives a job whose worker died to the next one', async () => {
		enqueue('first');
		enqueue('second');
		await claim(redis);
		await claim(redis);
		expect(await reclaim(redis)).toBe(2);
		expect(list(WORKING_KEY)).toEqual([]);
		expect(await claim(redis)).toBe('first');
		expect(await claim(redis)).toBe('second');
	});

	it.each([
		[{ kind: 'not-due' } as const, 'job'],
		[{ kind: 'retry', payload: 'job, attempt 1' } as const, 'job, attempt 1']
	])('puts a %o job back on the queue', async (outcome, queued) => {
		enqueue('job');
		await claim(redis);
		await settle(redis, 'job', outcome);
		expect(list(QUEUE_KEY)).toEqual([queued]);
		expect(list(WORKING_KEY)).toEqual([]);
		expect(list(DEAD_KEY)).toEqual([]);
	});

	it('keeps the newest 200 dead jobs', async () => {
		for (let n = 1; n <= 205; n++) {
			enqueue(`job ${n}`);
			await claim(redis);
			await settle(redis, `job ${n}`, { kind: 'dead', payload: `job ${n}` });
		}
		expect(list(DEAD_KEY)).toHaveLength(200);
		expect(list(DEAD_KEY)[0]).toBe('job 205');
		expect(list(DEAD_KEY).at(-1)).toBe('job 6');
		expect(list(WORKING_KEY)).toEqual([]);
	});
});
