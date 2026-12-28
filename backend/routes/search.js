import { Router } from 'express';
import Story from '../models/Story.js';
import Event from '../models/Event.js';
import Group from '../models/Group.js';
import GalleryItem from '../models/GalleryItem.js';
import Pillar from '../models/Pillar.js';
import Merchandise from '../models/Merchandise.js';
import { parseEventStart } from '../utils/eventDate.js';
import { cacheMiddleware } from '../middleware/cache.js';

const router = Router();

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LIMIT = 6;
const QUERY_TIMEOUT_MS = 2000;

const runTextSearch = async (q) => Promise.all([
    Story.find({ status: 'approved', $text: { $search: q } })
        .select('title excerpt region image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Event.find({ $text: { $search: q } })
        .select('title location date time image category').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Group.find({ $text: { $search: q } })
        .select('name description members').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    GalleryItem.find({ status: 'approved', $text: { $search: q } })
        .select('title url thumbnailUrl type').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Pillar.find({ $text: { $search: q } })
        .select('name role image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Merchandise.find({ $text: { $search: q } })
        .select('name price image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
]);

const runRegexSearch = async (re) => Promise.all([
    Story.find({ status: 'approved', $or: [{ title: re }, { excerpt: re }, { region: re }, { author: re }] })
        .select('title excerpt region image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Event.find({ $or: [{ title: re }, { location: re }, { type: re }, { description: re }] })
        .select('title location date time image category').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Group.find({ $or: [{ name: re }, { description: re }] })
        .select('name description members').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    GalleryItem.find({ status: 'approved', title: re })
        .select('title url thumbnailUrl type').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Pillar.find({ $or: [{ name: re }, { role: re }] })
        .select('name role image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
    Merchandise.find({ name: re })
        .select('name price image').limit(LIMIT).maxTimeMS(QUERY_TIMEOUT_MS).lean(),
]);

// GET /api/search?q=zugspitze — public content only, cached in L1/L2, max 6 hits per kind.
// Uses MongoDB text indexes first for fast word lookups, falling back to regex for partial prefixes (e.g. "alp").
router.get('/', cacheMiddleware(60), async (req, res, next) => {
    try {
        const q = String(req.query.q || '').trim().slice(0, 80);
        if (q.length < 2) return res.json({ results: [] });

        let [stories, events, groups, media, team, merch] = [[], [], [], [], [], []];
        let usedText = false;

        if (q.length >= 3) {
            try {
                [stories, events, groups, media, team, merch] = await runTextSearch(q);
                usedText = true;
            } catch {
                // Fall back to regex if a text index hasn't finished building yet
                usedText = false;
            }
        }

        const totalHits = stories.length + events.length + groups.length + media.length + team.length + merch.length;
        if (!usedText || totalHits === 0) {
            const re = new RegExp(escape(q), 'i');
            [stories, events, groups, media, team, merch] = await runRegexSearch(re);
        }

        const results = [
            ...stories.map(s => ({ kind: 'story', id: s._id, title: s.title, subtitle: s.region, image: s.image, href: `/stories/${s._id}` })),
            ...events.map(e => ({ kind: 'event', id: e._id, title: e.title, subtitle: [e.location, e.date].filter(Boolean).join(' · '), image: e.image, href: `/events/${e._id}`, start: parseEventStart(e.date, e.time) })),
            ...groups.map(g => ({ kind: 'group', id: g._id, title: g.name, subtitle: `${g.members?.length || 0} members`, href: '/community' })),
            ...media.map(m => ({ kind: 'media', id: m._id, title: m.title, subtitle: m.type === 'video' ? 'Video' : 'Photo', image: m.thumbnailUrl || m.url, href: '/gallery' })),
            ...team.map(p => ({ kind: 'team', id: p._id, title: p.name, subtitle: p.role, image: p.image, href: '/team' })),
            ...merch.map(m => ({ kind: 'shop', id: m._id, title: m.name, subtitle: m.price != null ? `€${m.price}` : 'Shop', image: m.image, href: '/shop' })),
        ];

        res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=120');
        res.json({ results });
    } catch (error) {
        next(error);
    }
});

export default router;
