// Server-rendered pages. The app draws everything in the browser, so on a slow phone a page used to be
// blank until all of the app's JavaScript had arrived, and only then asked the API for its data. Now the HTML
// itself carries both:
//   1. the page's readable content (heading, text, links) inside #root, which React replaces on start;
//      it fades in after a moment, so fast connections go straight to the real page without a flash
//   2. the API answers the page is about to request (<script id="mm-data">), which lib/api.ts reads
//      instead of making the round trip
import fs from 'fs/promises';
import path from 'path';
import mongoose from 'mongoose';
import { renderSharePage } from './sharePreview.js';
import { cacheEpoch } from '../middleware/cache.js';
import { getSettings } from '../controllers/settingsController.js';
import { listStories, getStory } from '../controllers/storyController.js';
import { listEvents, getEvent } from '../controllers/eventController.js';
import { listApproved } from '../controllers/galleryController.js';
import { listGroups } from '../controllers/communityController.js';
import { getPillars } from '../controllers/pillarController.js';
import { getApprovedReviews } from '../controllers/reviewController.js';
import { getMerchandises } from '../controllers/merchandiseController.js';

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Run a controller without HTTP: resolves with the JSON it would have sent, or null when it failed. */
const call = (handler, { params = {}, query = {} } = {}) => new Promise((resolve) => {
    const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        setHeader() { return this; },
        json(body) { resolve(this.statusCode < 400 ? JSON.parse(JSON.stringify(body)) : null); return this; },
    };
    Promise.resolve(handler({ method: 'GET', path: '/', headers: {}, params, query }, res, () => resolve(null))).catch(() => resolve(null));
});

const list = (items) => (items.length ? `<ul>${items.join('')}</ul>` : '');
const link = (href, title, meta) => `<li><a href="${href}">${esc(title)}</a>${meta ? `<p>${esc(meta)}</p>` : ''}</li>`;
const join = (...parts) => parts.filter(Boolean).join(' · ');
const paragraphs = (text) => String(text || '').split(/\n\n+/).filter(p => p.trim()).map(p => `<p>${esc(p)}</p>`).join('');

// `query` and `endpoint` must match what the page asks for (see also frontend/src/lib/prefetchData.ts)
const LISTS = {
    stories: { load: listStories, endpoint: '/stories', query: { page: 1, limit: 12 }, body: d => list(d.stories.map(s => link(`/stories/${s._id}`, s.title, s.excerpt))) },
    events: { load: listEvents, endpoint: '/events', query: { page: 1, limit: 20 }, body: d => list(d.events.map(e => link(`/events/${e._id}`, e.title, join(e.date, e.location, e.difficulty)))) },
    gallery: { load: listApproved, endpoint: '/gallery', query: { page: 1, limit: 50 }, body: d => list(d.items.map(i => `<li>${esc(i.title)}</li>`)) },
    community: { load: listGroups, endpoint: '/community/groups', body: d => list(d.groups.map(g => `<li><b>${esc(g.name)}</b><p>${esc(g.description)}</p></li>`)) },
    team: { load: getPillars, endpoint: '/pillars', body: d => list(d.map(p => `<li><b>${esc(p.name)}</b><p>${esc(p.role)}</p></li>`)) },
    reviews: { load: getApprovedReviews, endpoint: '/reviews', query: { page: 1, limit: 24 }, body: d => list(d.reviews.map(r => `<li><p>${esc(r.content)}</p><b>${esc(r.author?.name)}</b></li>`)) },
    shop: { load: getMerchandises, endpoint: '/merchandise', body: d => list(d.map(m => `<li><b>${esc(m.name)}</b><p>${esc(join(m.price, m.description))}</p></li>`)) },
};
const DETAILS = {
    stories: { load: getStory, item: d => d.story, body: s => `<h1>${esc(s.title)}</h1><p>${esc(join(s.author, s.region, s.date))}</p><p><b>${esc(s.excerpt)}</b></p>${paragraphs(s.content)}` },
    events: { load: getEvent, item: d => d.event, body: e => `<h1>${esc(e.title)}</h1><p>${esc(join(e.date, e.time, e.location, e.difficulty))}</p>${paragraphs(e.description)}` },
};

// The photo at the top of a story or trip, requested before any JavaScript. Must build the same URLs as
// srcSetFor in frontend/src/lib/img.ts, or the browser downloads the photo twice.
const HERO_WIDTHS = [480, 768, 1080, 1440, 1920];
const heroPreload = (image) => {
    const sized = (w) => {
        if (image.includes('images.unsplash.com')) {
            const u = new URL(image);
            const q = u.searchParams.get('q');
            u.searchParams.set('w', String(w));
            u.searchParams.set('auto', 'format');
            u.searchParams.set('fit', u.searchParams.get('fit') || 'crop');
            u.searchParams.set('q', q && Number(q) < 75 ? q : '72');
            return u.toString();
        }
        if (image.includes('res.cloudinary.com') && image.includes('/upload/')) {
            return image.replace(/\/upload\/(?:(?:[a-z]{1,3}_[^/,]+,?)+\/)?/, `/upload/w_${w},c_limit,f_auto,q_auto/`);
        }
        return null;
    };
    try {
        if (!sized(1)) return '';
        const srcset = HERO_WIDTHS.map(w => `${sized(w)} ${w}w`).join(', ');
        return `<link rel="preload" as="image" imagesrcset="${esc(srcset)}" imagesizes="100vw" fetchpriority="high" />\n`;
    } catch { return ''; } // malformed address
};

const ROUTE = /^\/(?:([a-z]+)(?:\/([a-f0-9]{24}))?\/?)?$/;
// Same key as lib/api.ts: endpoint + JSON of its params
const dataKey = (endpoint, query) => endpoint + JSON.stringify(query || {});
const isSectionOpen = (settings, key) => {
    const status = settings.settings.sections?.[key];
    return (status?.status ?? status ?? 'visible') === 'visible';
};
// Exact queries requested by the home page sections (keeps initial client round trips to zero)
const HOME_PRELOADS = [
    { section: 'stories', key: dataKey('/stories', { page: 1, limit: 10 }), load: () => call(listStories, { query: { page: 1, limit: 10 } }) },
    { section: 'events', key: dataKey('/events', { page: 1, limit: 4 }), load: () => call(listEvents, { query: { page: 1, limit: 4 } }) },
    { section: 'gallery', key: dataKey('/gallery', { page: 1, limit: 6 }), load: () => call(listApproved, { query: { page: 1, limit: 6 } }) },
    { section: 'team', key: dataKey('/pillars'), load: () => call(getPillars) },
    { section: 'reviews', key: dataKey('/reviews'), load: () => call(getApprovedReviews) },
];

const build = async (dist, reqPath, siteUrl, section, id) => {
    const source = id ? DETAILS[section] : LISTS[section];
    const [settings, data] = await Promise.all([
        call(getSettings),
        source ? call(source.load, id ? { params: { id } } : { query: source.query }) : null,
    ]);
    if (!settings) return null;

    const template = path.join(dist, section && !id ? `${section}.html` : 'index.html');
    const preload = { '/settings{}': settings };
    const maintenanceOn = !!settings.settings.maintenance?.enabled;
    // A section the admins have hidden (or not opened yet) must not show its content here either
    const open = !section || isSectionOpen(settings, section);
    const show = !!data && open && !maintenanceOn;
    let html = (id && show && await renderSharePage(template, reqPath, siteUrl, source.item(data)))
        || await fs.readFile(template, 'utf8');
    if (show) {
        preload[id ? `/${section}/${id}{}` : dataKey(source.endpoint, source.query)] = data;
        const body = source.body(id ? source.item(data) : data);
        if (id) html = html.replace('</head>', () => `${heroPreload(source.item(data).image || '')}</head>`);
        html = id
            ? html.replace(/<!--ssr-->[\s\S]*?<!--\/ssr-->/, () => `<main class="ssr">${body}</main>`)
            : html.replace('<!--ssr-list-->', () => body);
    } else if (!section && !id && !maintenanceOn) {
        const visible = HOME_PRELOADS.filter(p => isSectionOpen(settings, p.section));
        const rows = await Promise.all(visible.map(p => p.load()));
        visible.forEach((p, idx) => { if (rows[idx] != null) preload[p.key] = rows[idx]; });
    }
    // "<" escaped so text inside the data can never close the script tag
    const json = JSON.stringify({ at: Date.now(), data: preload }).replace(/</g, '\\u003c');
    return html.replace('</body>', () => `<script type="application/json" id="mm-data">${json}</script>\n</body>`);
};

const pages = new Map();
const TTL_MS = 30_000;
const MAX_PAGES = 300;

/** The finished HTML for a public page, or null to fall back to the plain files. */
export const renderPage = async (dist, reqPath, siteUrl) => {
    const [matched, section, id] = ROUTE.exec(reqPath) || [];
    if (matched === undefined || (section && !(id ? DETAILS : LISTS)[section])) return null;
    if (mongoose.connection.readyState !== 1) return null;

    const key = `${siteUrl}|${section || ''}|${id || ''}`;
    const hit = pages.get(key);
    if (hit && hit.epoch === cacheEpoch() && Date.now() - hit.at < TTL_MS) return hit.html;
    // The promise is kept, so many visitors arriving together share one render
    const entry = { epoch: cacheEpoch(), at: Date.now(), html: build(dist, reqPath, siteUrl, section, id).catch(() => null) };
    if (process.env.NODE_ENV === 'production') {
        if (pages.size >= MAX_PAGES) pages.delete(pages.keys().next().value);
        pages.set(key, entry);
        entry.html.then(html => { if (!html && pages.get(key) === entry) pages.delete(key); });
    }
    return entry.html;
};
