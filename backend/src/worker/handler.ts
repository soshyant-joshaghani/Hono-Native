import { log } from '../core/logger.js';
import { MAX_RETRIES, type Job } from '../core/queue.js';
import { runTask, UnknownTaskError } from './tasks.js';

/** What happens to a claimed payload. */
export type Outcome =
	| { kind: 'done' }
	/** Claimed before its retry time: back on the queue as it was. */
	| { kind: 'not-due' }
	/** Failed with tries left: `payload` goes back on the queue. */
	| { kind: 'retry'; payload: string }
	/** Never going to work: `payload` goes on the dead list. */
	| { kind: 'dead'; payload: string };

function readJob(raw: string): Job | null {
	try {
		const job = JSON.parse(raw) as Job | null;
		return typeof job?.task === 'string' ? job : null;
	} catch {
		return null;
	}
}

/** Retries are 5, 25 and 125 s apart, so a short outage does not use them all up at once. */
function afterFailure(job: Job, reason: string): Outcome {
	const attempt = (job.attempt ?? 0) + 1;
	const failed: Job = { ...job, attempt, last_error: reason.slice(0, 500) };
	if (attempt > MAX_RETRIES) {
		log.error('job failed permanently', { id: job.id, task: job.task, reason });
		delete failed.not_before;
		return { kind: 'dead', payload: JSON.stringify(failed) };
	}
	const wait = 5 ** attempt;
	log.warn('job failed, retrying', { id: job.id, task: job.task, reason, attempt, in_seconds: wait });
	failed.not_before = new Date(Date.now() + wait * 1000).toISOString();
	return { kind: 'retry', payload: JSON.stringify(failed) };
}

/** Run a claimed payload and say what to do with it. */
export async function handlePayload(raw: string): Promise<Outcome> {
	const job = readJob(raw);
	if (!job) {
		log.error('unreadable job payload, moved to the dead list');
		return { kind: 'dead', payload: raw };
	}
	if (job.not_before && Date.parse(job.not_before) > Date.now()) return { kind: 'not-due' };
	try {
		await runTask(job);
	} catch (error) {
		if (error instanceof UnknownTaskError) {
			log.error('unknown task, moved to the dead list', { id: job.id, task: job.task });
			return { kind: 'dead', payload: raw };
		}
		return afterFailure(job, error instanceof Error ? error.message : String(error));
	}
	log.info('job done', { id: job.id, task: job.task });
	return { kind: 'done' };
}
