// Stored background jobs: retried when they fail, picked up again after a crash, never run twice at once.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });
process.env.NODE_ENV = 'test';
process.env.RESEND_API_KEY = '';
process.env.GROQ_API_KEY = '';
process.env.REDIS_URL = '';

const TEST_DB = 'mountaineer-mallu-test-jobs';
let mongoose, Job, Campaign, User, GalleryItem, Notification, jobs;
const until = async (check, what) => {
    for (let i = 0; i < 150; i++) {
        if (await check()) return;
        await new Promise(r => setTimeout(r, 100));
    }
    assert.fail(`timed out waiting for: ${what}`);
};
const done = (type) => until(async () => !(await Job.exists({ type })), `${type} to finish`);

before(async () => {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set to run the tests.');
    ({ default: mongoose } = await import('mongoose'));
    [Job, Campaign, User, GalleryItem, Notification] = await Promise.all(
        ['Job', 'Campaign', 'User', 'GalleryItem', 'Notification'].map(async n => (await import(`../models/${n}.js`)).default));
    jobs = await import('../services/jobs.js');
    await import('../services/jobHandlers.js');
    await mongoose.connect(process.env.MONGODB_URI, { dbName: TEST_DB, serverSelectionTimeoutMS: 15000 });
    await mongoose.connection.db.dropDatabase();
    await Job.syncIndexes();
    await User.insertMany(Array.from({ length: 12 }, (_, i) => ({
        name: `Climber ${i}`, email: `jobs${i}@example.test`, password: 'not-used-here', gdprConsent: true, googleId: `jobs-${i}`,
    })));
    jobs.startJobs();
});

after(async () => {
    await jobs?.stopJobs(2000);
    if (mongoose?.connection.readyState === 1 && mongoose.connection.db.databaseName === TEST_DB) await mongoose.connection.db.dropDatabase();
    await mongoose?.disconnect();
    setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test('jobs run once each, at most four at a time, and are removed when done', async () => {
    let running = 0, peak = 0;
    const seen = [];
    jobs.defineJob('count', async ({ n }) => {
        peak = Math.max(peak, ++running);
        await new Promise(r => setTimeout(r, 30));
        running--; seen.push(n);
    });
    await jobs.addJobs('count', Array.from({ length: 20 }, (_, n) => ({ n })));
    await done('count');
    assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 20 }, (_, n) => n));
    assert.ok(peak <= 4, `saw ${peak} at once`);
});

test('a job left behind by a crashed server is picked up; a live one is left alone', async () => {
    const seen = [];
    jobs.defineJob('left', async ({ who }) => { seen.push(who); });
    await Job.create([
        { type: 'left', payload: { who: 'crashed' }, status: 'running', attempts: 1, lockedUntil: new Date(Date.now() - 1000) },
        { type: 'left', payload: { who: 'alive' }, status: 'running', attempts: 1, lockedUntil: new Date(Date.now() + 60_000) },
    ]);
    await jobs.addJob('left', { who: 'new' });
    await until(async () => await Job.countDocuments({ type: 'left' }) === 1, 'two jobs to finish');
    assert.deepEqual(seen.sort(), ['crashed', 'new']);
});

test('a job that keeps failing is given up, kept for inspection, and reported once', async () => {
    let gaveUp = 0;
    jobs.defineJob('broken', async () => { throw new Error('no luck'); }, () => { gaveUp++; });
    await jobs.addJob('broken', {}, { maxAttempts: 1, key: 'broken' });
    await until(() => gaveUp === 1, 'the job to be given up');
    const row = await Job.findOne({ type: 'broken' }).lean();
    assert.equal(row.status, 'failed');
    assert.equal(row.lastError, 'no luck');
    assert.equal(await jobs.addJob('broken', {}, { maxAttempts: 1, key: 'broken' }), true, 'a failed job must not block a new one');
});

test('the same job is not queued twice while it is still going', async () => {
    let release;
    const gate = new Promise(r => { release = r; });
    jobs.defineJob('single', () => gate);
    assert.equal(await jobs.addJob('single', {}, { key: 'single' }), true);
    assert.equal(await jobs.addJob('single', {}, { key: 'single' }), false);
    release();
    await done('single');
});

test('a campaign continues where it stopped instead of emailing everyone again', async () => {
    const people = await User.find().sort({ _id: 1 }).select('_id').lean();
    const campaign = await Campaign.create({
        prompt: 'x', subject: 'x', status: 'sending', createdBy: people[0]._id,
        sendCursor: people[4]._id, sendUntil: people[10]._id, recipientCount: 5, // stopped after 5; person 12 joined later
    });
    await jobs.addJob('campaign', { campaignId: campaign._id });
    await done('campaign');
    const after = await Campaign.findById(campaign._id).lean();
    assert.equal(after.status, 'sent');
    assert.equal(after.recipientCount, 11);
});

test('bulk photo tagging ends even when the AI has no answer, and tells the admin', async () => {
    const admin = await User.findOne().lean();
    await GalleryItem.insertMany(Array.from({ length: 7 }, (_, i) => ({
        title: `Photo ${i}`, type: 'image', url: `https://images.unsplash.com/t-${i}`, status: 'approved', uploadedBy: admin._id,
    })));
    await jobs.addJob('gallery-tag-all', { requestedBy: admin._id }, { key: 'gallery-tag-all' });
    await done('gallery-tag-all');
    const note = await Notification.findOne({ recipient: admin._id }).lean();
    assert.match(note.title, /^Photo tagging finished: \d of 7 tagged$/);
});
