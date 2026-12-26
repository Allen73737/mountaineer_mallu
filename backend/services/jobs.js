import mongoose from 'mongoose';
import Job from '../models/Job.js';
import logger from '../utils/logger.js';

/**
 * Durable background jobs, stored in MongoDB: a crash, deploy or restart doesn't lose them, and any server
 * can pick them up. For quick in-memory side effects that may be lost, see jobQueue.js.
 *
 * A job runs at least once: if a server dies half-way, another one starts it again once its lock runs out.
 * Handlers live in services/jobHandlers.js and receive the job's payload.
 */
const CONCURRENCY = Math.max(1, parseInt(process.env.JOB_CONCURRENCY || '4', 10));
const LOCK_MS = 60_000;
const POLL_MS = 15_000; // jobs added on this server start at once; this finds retries and other servers' leftovers

const handlers = new Map();
/** `onFailed(payload)` runs once if the job is given up for good. */
export const defineJob = (type, handler, onFailed) => handlers.set(type, { handler, onFailed });

let started = false;
let poll = null;
let claiming = false;
let wanted = false;
const running = new Set();

const claim = () => {
    const now = new Date();
    return Job.findOneAndUpdate(
        {
            type: { $in: [...handlers.keys()] },
            $or: [{ status: 'queued', runAt: { $lte: now } }, { status: 'running', lockedUntil: { $lt: now } }],
        },
        { $set: { status: 'running', lockedUntil: new Date(+now + LOCK_MS) }, $inc: { attempts: 1 } },
        { new: true, sort: { priority: -1, runAt: 1 } }
    ).lean();
};

const run = async (job) => {
    // Attempts are part of the filter: if this server stalled and lost the job, it can't touch the new run
    const mine = { _id: job._id, attempts: job.attempts };
    const heartbeat = setInterval(() => {
        Job.updateOne(mine, { lockedUntil: new Date(Date.now() + LOCK_MS) }).catch(() => {});
    }, LOCK_MS / 3);
    try {
        if (job.attempts > job.maxAttempts) throw new Error(job.lastError || 'the server stopped while running it');
        await handlers.get(job.type).handler(job.payload || {});
        await Job.deleteOne(mine);
    } catch (err) {
        const lastError = String(err?.message || err).slice(0, 500);
        if (job.attempts < job.maxAttempts) {
            const delay = Math.min(5000 * 4 ** (job.attempts - 1), 10 * 60_000);
            logger.warn(`[Jobs] ${job.type} failed (${lastError}); attempt ${job.attempts}/${job.maxAttempts}, again in ${delay / 1000}s`);
            await Job.updateOne(mine, { $set: { status: 'queued', runAt: new Date(Date.now() + delay), lastError } }).catch(() => {});
        } else {
            logger.error(`[Jobs] ${job.type} failed permanently: ${lastError}`);
            await Job.updateOne(mine, { $set: { status: 'failed', failedAt: new Date(), lastError }, $unset: { key: 1 } }).catch(() => {});
            await Promise.resolve(handlers.get(job.type).onFailed?.(job.payload || {})).catch(() => {});
        }
    } finally {
        clearInterval(heartbeat);
    }
};

const work = async () => {
    if (!started || mongoose.connection.readyState !== 1) return;
    if (claiming) { wanted = true; return; } // something arrived meanwhile: look again afterwards
    claiming = true;
    try {
        do {
            wanted = false;
            while (started && running.size < CONCURRENCY) {
                const job = await claim();
                if (!job) break;
                const task = run(job).finally(() => { running.delete(task); work(); });
                running.add(task);
            }
        } while (wanted && running.size < CONCURRENCY);
    } catch (err) {
        logger.warn(`[Jobs] could not look for work: ${err.message}`);
    } finally {
        claiming = false;
    }
};

/**
 * Save jobs of one type. Resolves once they are stored, so a caller that answers "done" can rely on it.
 * @returns {Promise<boolean>} false when a job with the same `key` is already waiting or running
 */
export const addJobs = async (type, payloads, { key, priority = 0, maxAttempts = 3 } = {}) => {
    if (!payloads.length) return true;
    try {
        await Job.insertMany(payloads.map(payload => ({ type, payload, priority, maxAttempts, ...(key && { key }) })));
    } catch (err) {
        if (err.code === 11000 && key) return false;
        throw err;
    }
    work();
    return true;
};
export const addJob = (type, payload, options) => addJobs(type, [payload], options);

export const startJobs = () => {
    if (started) return;
    started = true;
    poll = setInterval(work, POLL_MS);
    poll.unref();
    work();
};

/** Stop taking jobs and give running ones a moment; whatever is left is picked up after the restart. */
export const stopJobs = async (timeoutMs = 6000) => {
    started = false;
    clearInterval(poll);
    await Promise.race([
        Promise.allSettled([...running]),
        new Promise(resolve => setTimeout(resolve, timeoutMs).unref()),
    ]);
};
export const runningJobs = () => running.size;
