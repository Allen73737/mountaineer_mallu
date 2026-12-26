// Query budgets and race checks: endpoints that work on many records must not run a query per record,
// and two people acting at the same moment must not undo each other's change.
//
// Runs against its own database (mountaineer-mallu-test-queries on MONGODB_URI), wiped before and after.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });
process.env.NODE_ENV = 'test';
// Blank rather than deleted: index.js loads .env again and would bring a deleted key back
process.env.RESEND_API_KEY = '';
process.env.REDIS_URL = '';
process.env.SENTRY_DSN = '';
process.env.GROQ_API_KEY = '';

const TEST_DB = 'mountaineer-mallu-test-queries';
const ORIGIN = (process.env.CLIENT_URL || 'http://localhost:5174').split(',')[0];

let request, mongoose, app, token, User, Story, Event, GalleryItem, Group, Post, Notification;
let admin, people;
let ops = [];

const model = async (name) => (await import(`../models/${name}.js`)).default;

before(async () => {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set to run the tests.');
    ({ default: request } = await import('supertest'));
    ({ default: mongoose } = await import('mongoose'));
    ({ default: app } = await import('../index.js'));
    const { generateToken } = await import('../middleware/auth.js');
    token = (user) => `jwt=${generateToken(user._id, user.tokenVersion)}`;
    [User, Story, Event, GalleryItem, Group, Post, Notification] = await Promise.all(
        ['User', 'Story', 'Event', 'GalleryItem', 'Group', 'Post', 'Notification'].map(model));

    await mongoose.connect(process.env.MONGODB_URI, { dbName: TEST_DB, serverSelectionTimeoutMS: 15000 });
    assert.equal(mongoose.connection.db.databaseName, TEST_DB, 'refusing to run outside the test database');
    await mongoose.connection.db.dropDatabase();
    await Promise.all(mongoose.modelNames().map(n => mongoose.model(n).init().catch(() => {})));
    await User.syncIndexes();

    // insertMany skips the password hashing hook, which these accounts don't need: they sign in by token
    people = await User.insertMany(Array.from({ length: 30 }, (_, i) => ({
        name: `Climber ${i}`, email: `climber${i}@example.test`, password: 'not-used-here', gdprConsent: true, isProfileComplete: true,
        googleId: `test-${i}`,
    })));
    [admin] = await User.insertMany([{
        name: 'Queries Admin', email: 'queries-admin@example.test', password: 'not-used-here', role: 'superadmin', googleId: 'test-admin',
        permissions: { manageStories: true, manageEvents: true, manageGallery: true, manageCommunity: true, manageUsers: true },
    }]);
    mongoose.set('debug', (collection, method) => { if (method !== 'createIndex') ops.push(`${collection}.${method}`); });
});

after(async () => {
    mongoose?.set('debug', false);
    if (mongoose?.connection.readyState === 1 && mongoose.connection.db.databaseName === TEST_DB) {
        await mongoose.connection.db.dropDatabase();
    }
    await mongoose?.disconnect();
    setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

const as = (user, method, url) => request(app)[method](url).set('Origin', ORIGIN).set('Cookie', token(user));

// Notifications and audit lines are written after the response goes out: wait until the database goes quiet
const settle = async () => {
    for (let last = -1; last !== ops.length;) { last = ops.length; await new Promise(r => setTimeout(r, 150)); }
};
// The debug hook sees a call when it starts, so on a slow machine the rows can still be on their way
const notified = async (type, expected) => {
    let n = 0;
    for (let i = 0; i < 50 && n < expected; i++) {
        n = await Notification.countDocuments({ type });
        if (n < expected) await new Promise(r => setTimeout(r, 100));
    }
    return n;
};
const countOps = async (t, fn) => {
    await settle();
    ops = [];
    const res = await fn();
    await settle();
    t.diagnostic(`${ops.length} database calls: ${[...new Set(ops)].join(', ')}`);
    return { res, count: ops.length };
};

const storyDoc = (i, extra = {}) => ({
    title: `Ridge ${i}`, excerpt: 'x', content: 'y'.repeat(4000), author: 'x', date: 'x', region: 'Alps',
    image: 'https://images.unsplash.com/photo-1', createdBy: people[i % people.length]._id, status: 'pending', ...extra,
});
const eventDoc = (extra = {}) => ({
    title: 'Test Ridge', date: 'Dec 20, 2099', time: '7:00 AM', location: 'Test Valley', difficulty: 'Beginner',
    totalSlots: 40, type: 'Trek', image: 'https://images.unsplash.com/photo-1', createdBy: admin._id, ...extra,
});

test('approving 30 stories at once notifies every author without a query per story', async (t) => {
    const stories = await Story.insertMany(people.map((_, i) => storyDoc(i)));
    const { res, count } = await countOps(t, () => as(admin, 'patch', '/api/stories/bulk-status')
        .send({ ids: stories.map(s => s._id), status: 'approved' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await notified('story_status', 30), 30);
    assert.ok(count <= 7, `expected at most 7 database calls, saw ${count}`);
});

test('approving 30 photos at once notifies every uploader without a query per photo', async (t) => {
    const items = await GalleryItem.insertMany(people.map((p, i) => ({ type: 'image', url: 'https://x.test/a.jpg', title: `Photo ${i}`, uploadedBy: p._id })));
    const { res, count } = await countOps(t, () => as(admin, 'patch', '/api/gallery/bulk-status')
        .send({ ids: items.map(s => s._id), status: 'approved' }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await notified('media_status', 30), 30);
    assert.ok(count <= 7, `expected at most 7 database calls, saw ${count}`);
});

test('a group page loads its people once, however many lists they appear in', async (t) => {
    const ids = people.map(p => p._id);
    const group = await Group.create({ name: 'Query Team', description: 'x', members: ids, moderators: [ids[0]], pendingRequests: [admin._id], createdBy: ids[0] });
    await Post.insertMany(ids.slice(0, 10).map((author, i) => ({
        content: `Post ${i}`, group: group._id, author, mentions: [ids[i + 1]], comments: [{ author: ids[i + 2], content: 'hi' }], reactions: [{ user: ids[3], emoji: 'fire' }],
    })));
    const { res, count } = await countOps(t, () => as(people[0], 'get', `/api/community/groups/${group._id}`));
    assert.equal(res.status, 200);
    assert.ok(count <= 5, `expected at most 5 database calls, saw ${count}`);
    // Same shape the pages read
    const { group: g, posts } = res.body;
    assert.equal(g.members.length, 30);
    assert.equal(g.members[0].name, 'Climber 0');
    assert.equal(g.pendingRequests[0].name, 'Queries Admin');
    assert.equal(g.createdBy.name, 'Climber 0');
    assert.equal(posts.length, 10);
    for (const p of posts) {
        assert.match(p.author.name, /^Climber/);
        assert.match(p.comments[0].author.name, /^Climber/);
        assert.match(p.mentions[0].name, /^Climber/);
        assert.equal(p.author.email, undefined);
        assert.equal(p.reactions[0].emoji, 'fire');
    }
});

test('public lists leave out what cards never show', async () => {
    const stories = await request(app).get('/api/stories?limit=50');
    assert.ok(stories.body.stories.length > 0);
    assert.ok(stories.body.stories.every(s => s.content === undefined && s.title && s.excerpt), 'list carries full articles');
    const one = await request(app).get(`/api/stories/${stories.body.stories[0]._id}`);
    assert.equal(one.body.story.content.length, 4000, 'the story page still gets the whole article');
    const all = await as(admin, 'get', '/api/stories/all');
    assert.equal(all.body.stories[0].content.length, 4000, 'the admin editor still gets the whole article');

    const groups = await request(app).get('/api/community/groups');
    const team = groups.body.groups.find(g => g.name === 'Query Team');
    assert.equal(team.memberCount, 30);
    assert.equal(team.pendingCount, 1);
    assert.equal(team.members, undefined, 'visitors must not get the member list');
    assert.equal(team.pendingRequests, undefined, 'visitors must not get join requests');
});

test('events keep slotsLeft in lists, and odd page numbers are not a server error', async () => {
    await Event.create(eventDoc({ participants: [people[0]._id] }));
    const list = await request(app).get('/api/events');
    assert.equal(list.body.events[0].slotsLeft, 39);
    for (const q of ['page=-3', 'limit=-5', 'page=abc&limit=0']) {
        assert.equal((await request(app).get(`/api/events?${q}`)).status, 200, q);
    }
});

test('people acting at the same moment do not undo each other', async () => {
    const event = await Event.create(eventDoc({ participants: people.slice(0, 10).map(p => p._id) }));
    const cancels = await Promise.all(people.slice(0, 10).map(p => as(p, 'delete', `/api/events/${event._id}/unregister`)));
    assert.deepEqual([...new Set(cancels.map(r => r.status))], [200]);
    assert.equal((await Event.findById(event._id)).participants.length, 0, 'a cancelled place came back');

    const item = await GalleryItem.create({ type: 'image', url: 'https://x.test/a.jpg', title: 'Liked', uploadedBy: admin._id, status: 'approved' });
    const likes = await Promise.all(people.map(p => as(p, 'post', `/api/gallery/${item._id}/like`)));
    assert.ok(likes.every(r => r.status === 200));
    assert.equal((await GalleryItem.findById(item._id)).likes.length, 30);
    const unlike = await as(people[0], 'post', `/api/gallery/${item._id}/like`);
    assert.equal(unlike.body.message, 'Unliked');
    assert.equal(unlike.body.likesCount, 29);

    const group = await Group.create({ name: 'Race Team', description: 'x', members: people.map(p => p._id), moderators: [people[0]._id], createdBy: people[0]._id });
    const post = await Post.create({ content: 'hi', group: group._id, author: people[0]._id });
    const url = `/api/community/groups/${group._id}`;
    const react = (p, emoji) => as(p, 'post', `${url}/posts/${post._id}/react`).send({ emoji });
    assert.ok((await Promise.all(people.map(p => react(p, 'fire')))).every(r => r.status === 200));
    assert.equal((await Post.findById(post._id)).reactions.length, 30);
    assert.equal((await react(people[1], 'clap')).body.reactions.find(r => r.user === String(people[1]._id)).emoji, 'clap');
    assert.equal((await react(people[1], 'clap')).body.reactions.length, 29);

    const leaves = await Promise.all(people.slice(10, 20).map(p => as(p, 'post', `${url}/leave`)));
    assert.ok(leaves.every(r => r.status === 200));
    assert.equal((await Group.findById(group._id)).members.length, 20, 'someone who left is back in the group');
});

test('registering twice over time leaves one reminder, and it can be switched off', async () => {
    const event = await Event.create(eventDoc());
    const me = people[25];
    assert.equal((await as(me, 'post', `/api/events/${event._id}/register`)).status, 200);
    const off = await as(me, 'patch', `/api/users/me/expeditions/${event._id}/reminder`).send({ enabled: false });
    assert.equal(off.body.enabled, false, JSON.stringify(off.body));
    const mine = await as(me, 'get', '/api/users/me/expeditions');
    assert.equal(mine.body.expeditions.length, 1);
    assert.equal(mine.body.expeditions[0].eventId.title, 'Test Ridge');
    assert.equal(mine.body.expeditions[0].enabled, false);
    assert.equal((await as(people[26], 'patch', `/api/users/me/expeditions/${event._id}/reminder`).send({ enabled: true })).status, 404);
});

test('collections, downloads and wishlist keep working', async () => {
    const me = people[27];
    const item = await GalleryItem.create({ type: 'image', url: 'https://x.test/a.jpg', title: 'Saved', uploadedBy: admin._id, status: 'approved' });
    const made = await as(me, 'post', '/api/users/collections').send({ name: 'Favourites' });
    assert.equal(made.status, 201);
    const cid = made.body.collections[0]._id;
    for (let i = 0; i < 2; i++) assert.equal((await as(me, 'post', `/api/users/collections/${cid}/items`).send({ itemId: item._id })).status, 200);
    assert.equal((await as(me, 'post', '/api/users/downloads').send({ itemId: item._id })).body.downloads.length, 1);
    const profile = await as(me, 'get', '/api/users/me');
    assert.equal(profile.body.user.collections[0].items.length, 1);
    assert.equal(profile.body.user.collections[0].items[0].title, 'Saved');
    assert.equal(profile.body.user.downloads[0].title, 'Saved');
    assert.equal((await as(me, 'post', `/api/users/collections/${item._id}/items`).send({ itemId: item._id })).status, 404);

    const product = (await (await model('Merchandise')).create({ name: 'Rope', description: 'x', price: 10, image: 'x', category: 'gear' }));
    assert.equal((await as(me, 'patch', `/api/users/me/wishlist/${product._id}`)).body.wishlist.length, 1);
    assert.equal((await as(me, 'get', '/api/users/me/wishlist')).body.wishlist[0].name, 'Rope');
    assert.equal((await as(me, 'patch', `/api/users/me/wishlist/${product._id}`)).body.wishlist.length, 0);
});

test('comments only land on posts of the group you are in', async () => {
    const mine = await Group.create({ name: 'Mine', description: 'x', members: [people[5]._id], createdBy: people[5]._id });
    const theirs = await Group.create({ name: 'Theirs', description: 'x', members: [people[6]._id], createdBy: people[6]._id });
    const post = await Post.create({ content: 'private', group: theirs._id, author: people[6]._id });
    const res = await as(people[5], 'post', `/api/community/groups/${mine._id}/posts/${post._id}/comments`).send({ content: 'sneaky' });
    assert.equal(res.status, 404, 'commented on (and read) a post from a group they are not in');
});

test('the daily reminder run is claimed once, however many servers are running', async () => {
    const { claimDailyJob } = await import('../services/cron.js');
    const claims = await Promise.all(Array.from({ length: 5 }, () => claimDailyJob('test-job')));
    assert.equal(claims.filter(Boolean).length, 1);
});

test('a campaign can only be sent once, even on a double click', async () => {
    const Campaign = await model('Campaign');
    const campaign = await Campaign.create({ prompt: 'x', subject: 'x', status: 'draft', createdBy: admin._id });
    const results = await Promise.all([1, 2, 3].map(() => as(admin, 'post', `/api/admin/campaigns/${campaign._id}/approve`)));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 400, 400]);
    await settle();
});

test('many visitors asking for an uncached list share one database read', async (t) => {
    const { res, count } = await countOps(t, () => Promise.all(Array.from({ length: 25 }, () => request(app).get('/api/stories?limit=17'))));
    assert.ok(res.every(r => r.status === 200 && r.body.stories.length === 17));
    assert.ok(count <= 3, `expected at most 3 database calls, saw ${count}`);
});

test('username checks ignore case and use an index', async () => {
    assert.equal((await request(app).get('/api/auth/check-username/CLIMBER%203')).body.available, false);
    assert.equal((await request(app).get('/api/auth/check-username/Nobody%20Yet')).body.available, true);
    const plan = JSON.stringify(await User.findOne({ name: 'climber 3' }).collation({ locale: 'en', strength: 2 }).explain('queryPlanner'));
    assert.match(plan, /IXSCAN/);
});

test('unknown API routes answer in JSON and errors are never cached', async () => {
    const res = await request(app).get('/api/nope').expect(404);
    assert.ok(res.body.error);
    const missing = await request(app).get('/api/stories/ffffffffffffffffffffffff').expect(404);
    assert.match(missing.headers['cache-control'], /no-store/);
});

test('reviews come a page at a time, with the average over all of them', async () => {
    const Review = await model('Review');
    await Review.insertMany(Array.from({ length: 30 }, (_, i) => ({
        author: people[i]._id, content: `Review ${i}`, rating: i < 10 ? 5 : 4, status: i === 29 ? 'pending' : 'approved',
    })));
    const first = (await request(app).get('/api/reviews?page=1&limit=24')).body;
    const second = (await request(app).get('/api/reviews?page=2&limit=24')).body;
    assert.equal(first.reviews.length, 24);
    assert.equal(second.reviews.length, 5);
    assert.equal(new Set([...first.reviews, ...second.reviews].map(r => r._id)).size, 29);
    assert.equal(first.total, 29);
    assert.ok(Math.abs(first.average - (10 * 5 + 19 * 4) / 29) < 0.001);
    const five = (await request(app).get('/api/reviews?page=1&limit=24&rating=5')).body;
    assert.deepEqual([five.reviews.length, five.pagination.total, five.total], [10, 10, 29]);
    assert.ok(Array.isArray((await request(app).get('/api/reviews')).body), 'the home page still gets a plain list');
    const all = (await as(admin, 'get', '/api/reviews/admin?page=1&limit=50')).body;
    assert.equal(all.pagination.total, 30);
});

test('visitor speed readings are stored and summarised for admins', async () => {
    const send = (rows) => request(app).post('/api/vitals').set('Origin', ORIGIN).set('Content-Type', 'text/plain').send(JSON.stringify(rows)).expect(204);
    await send([1000, 2000, 3000, 9000].map(value => ({ name: 'LCP', value, page: '/gallery', mobile: value === 9000 })));
    await send([{ name: 'constructor', value: 1 }, { name: 'CLS', value: 'x' }]);
    const Vital = await model('Vital');
    for (let i = 0; i < 50 && await Vital.countDocuments() < 4; i++) await new Promise(r => setTimeout(r, 100));
    const { body } = await as(admin, 'get', '/api/vitals');
    assert.deepEqual([body.summary.LCP.samples, body.summary.LCP.p75, body.summary.LCP.mobile, body.summary.LCP.poorVisits], [4, 9000, 9000, 1]);
    assert.equal(body.summary.CLS.p75, null);
    assert.equal(body.slowest[0].page, '/gallery');
    assert.equal((await as(people[0], 'get', '/api/vitals')).status, 403);
});
