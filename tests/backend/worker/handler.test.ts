import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from '../../../backend/src/core/queue.js';
import type { Outcome } from '../../../backend/src/worker/handler.js';

const run = vi.hoisted(() => ({ fail: false }));

vi.mock('../../../backend/src/worker/tasks.js', async () => {
	const actual = await vi.importActual<typeof import('../../../backend/src/worker/tasks.js')>(
		'../../../backend/src/worker/tasks.js'
	);
	return {
		...actual,
		runTask: async (job: Job) => {
			if (run.fail) throw new Error('boom');
			return actual.runTask(job);
		}
	};
});

const { handlePayload } = await import('../../../backend/src/worker/handler.js');

const job = (overrides: Partial<Job> = {}): string =>
	JSON.stringify({
		id: '1',
		task: 'ping',
		args: { message: 'hi' },
		enqueued_at: new Date().toISOString(),
		...overrides
	});

function payloadOf(outcome: Outcome, kind: 'retry' | 'dead'): Job {
	expect(outcome.kind).toBe(kind);
	return JSON.parse((outcome as { payload: string }).payload) as Job;
}

describe('worker handlePayload', () => {
	let logs: string[];

	beforeEach(() => {
		run.fail = false;
		logs = [];
		for (const method of ['log', 'warn', 'error'] as const) {
			vi.spyOn(console, method).mockImplementation((line: string) => void logs.push(String(line)));
		}
	});

	it('runs ping and logs "ping job received: <message>"', async () => {
		expect(await handlePayload(job())).toEqual({ kind: 'done' });
		expect(logs.some((line) => line.includes('ping job received: hi'))).toBe(true);
	});

	it.each([job({ task: 'nope' }), job({ task: 'toString' }), '{not json', 'null', '{"id":"1"}'])(
		'keeps %s on the dead list, untouched',
		async (raw) => {
			expect(await handlePayload(raw)).toEqual({ kind: 'dead', payload: raw });
		}
	);

	it('retries a failed task 5, 25 and 125 s later, then gives up', async () => {
		vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') });
		try {
			run.fail = true;
			let raw = job();
			for (const [attempt, wait] of [
				[1, 5],
				[2, 25],
				[3, 125]
			] as const) {
				const next = payloadOf(await handlePayload(raw), 'retry');
				expect(next).toMatchObject({ id: '1', task: 'ping', args: { message: 'hi' }, attempt, last_error: 'boom' });
				expect(Date.parse(next.not_before!) - Date.now()).toBe(wait * 1000);
				vi.advanceTimersByTime(wait * 1000);
				raw = JSON.stringify(next);
			}
			const dead = payloadOf(await handlePayload(raw), 'dead');
			expect(dead).toMatchObject({ attempt: 4, last_error: 'boom' });
			expect(dead.not_before).toBeUndefined();
			expect(logs.some((line) => line.includes('failed permanently'))).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves a retry alone until its time', async () => {
		const early = job({ attempt: 1, not_before: new Date(Date.now() + 60_000).toISOString() });
		expect(await handlePayload(early)).toEqual({ kind: 'not-due' });
		expect(logs.some((line) => line.includes('ping job received'))).toBe(false);
		const due = job({ attempt: 1, not_before: new Date(Date.now() - 1).toISOString() });
		expect(await handlePayload(due)).toEqual({ kind: 'done' });
	});
});
