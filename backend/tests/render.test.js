// Server-rendered pages: the HTML must carry the page's content and data, never content that isn't public,
// and nothing typed by a user may break out of the markup.
//   npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });
process.env.NODE_ENV = 'test';
process.env.REDIS_URL = '';

const TEST_DB = 'mountaineer-mallu-test-render';
const SITE = 'https://example.test';
const SHELL = '<html><head><title>Site</title><meta property="og:title" content="generic" /></head><body><div id="root"><!--ssr--><main class="ssr"><h1>Site</h1><!--ssr-list--></main><!--/ssr--></div></body></html>';
let mongoose, renderPage, Story, SiteSettings, dist, live, draft;

const embedded = (html) => JSON.parse(/<script type="application\/json" id="mm-data">([\s\S]*?)<\/script>/.exec(html)[1]).data;
const page = (p) => renderPage(dist, p, SITE);

before(async () => {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI must be set to run the tests.');
    ({ default: mongoose } = await import('mongoose'));
    ({ renderPage } = await import('../utils/renderPage.js'));
    ({ default: Story } = await import('../models/Story.js'));
    ({ default: SiteSettings } = await import('../models/SiteSettings.js'));
    await mongoose.connect(process.env.MONGODB_URI, { dbName: TEST_DB, serverSelectionTimeoutMS: 15000 });
    await mongoose.connection.db.dropDatabase();
    const story = (extra) => ({ region: 'Bavaria', author: 'Anu', date: 'May 2026', excerpt: 'Cold & bright', image: 'https://images.unsplash.com/photo-1?w=1600&q=80', createdBy: new mongoose.Types.ObjectId(), ...extra });
    await Story.collection.insertMany([
        story({ title: 'Costs $& <b>nothing</b>', content: 'First.\n\n</script><script>alert(1)</script>', status: 'approved', createdAt: new Date() }),
        story({ title: 'Secret draft', content: 'Not yet', status: 'pending', createdAt: new Date() }),
    ]);
    live = await Story.findOne({ status: 'approved' });
    draft = await Story.findOne({ status: 'pending' });
    dist = await fs.mkdtemp(path.join(os.tmpdir(), 'mm-render-'));
    await Promise.all(['index', 'stories'].map(f => fs.writeFile(path.join(dist, `${f}.html`), SHELL)));
});

after(async () => {
    if (dist) await fs.rm(dist, { recursive: true, force: true });
    if (mongoose?.connection.readyState === 1 && mongoose.connection.db.databaseName === TEST_DB) await mongoose.connection.db.dropDatabase();
    await mongoose?.disconnect();
    setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
});

test('a story page carries its text, its data and an early photo request', async () => {
    const html = await page(`/stories/${live._id}`);
    assert.match(html, /<h1>Costs \$&amp; &lt;b&gt;nothing&lt;\/b&gt;<\/h1>/);
    assert.match(html, /<title>Costs \$&amp; &lt;b/);
    assert.match(html, /<p>First\.<\/p>/);
    assert.match(html, /<link rel="preload" as="image" imagesrcset="https:\/\/images\.unsplash\.com\/photo-1\?w=480/);
    assert.equal(embedded(html)[`/stories/${live._id}{}`].story.title, live.title);
    assert.ok(!html.includes('<script>alert(1)'), 'user text escaped from its place');
});

test('a list page carries its links and the data under the key the app asks for', async () => {
    const html = await page('/stories');
    assert.ok(html.includes(`href="/stories/${live._id}"`));
    assert.ok(!html.includes('Secret draft'), 'unapproved story leaked');
    const list = embedded(html)['/stories{"page":1,"limit":12}'];
    assert.equal(list.stories.length, 1);
    assert.equal(list.stories[0].content, undefined);
});

test('drafts, unknown items and other routes are not rendered', async () => {
    const html = await page(`/stories/${draft._id}`);
    assert.ok(!html.includes('Secret draft') && !html.includes('Not yet'));
    assert.equal(await page('/portal'), null);
    assert.equal(await page('/stories/not-an-id'), null);
});

test('a section the admins have hidden does not leak into the HTML', async () => {
    const settings = await SiteSettings.getInstance();
    settings.sections.stories = { status: 'hidden', bgTheme: 'white' };
    settings.markModified('sections');
    await settings.save();
    // The settings answer is cached for a minute: ask as if that minute had passed
    const realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try {
        for (const p of ['/stories', `/stories/${live._id}`]) {
            const html = await page(p);
            assert.ok(!html.includes('First.') && !html.includes('Cold &amp; bright') && !html.includes('Costs'), `${p} leaked`);
            assert.deepEqual(Object.keys(embedded(html)), ['/settings{}']);
        }
    } finally { Date.now = realNow; }
});
