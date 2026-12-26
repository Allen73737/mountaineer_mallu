import express, { Router } from 'express';
import mongoose from 'mongoose';
import Vital from '../models/Vital.js';
import { authenticate, authorize } from '../middleware/auth.js';
import logger from '../utils/logger.js';

/**
 * Real-user performance monitoring. Browsers report Core Web Vitals (see frontend/src/lib/vitals.ts)
 * with navigator.sendBeacon; they are kept in the database, so the figures cover every server and survive
 * restarts, and admins read the p75, the figure Google uses to judge a page. Poor readings are also logged.
 */
const router = Router();

// Google's thresholds (ms, except CLS which is unitless): up to `good` is good, above `poor` is poor
const LIMITS = {
    LCP: { good: 2500, poor: 4000 }, INP: { good: 200, poor: 500 }, CLS: { good: 0.1, poor: 0.25 },
    FCP: { good: 1800, poor: 3000 }, TTFB: { good: 800, poor: 1800 },
};
const DAYS = 7;
const MAX_READ = 10_000;

// sendBeacon posts text/plain (a JSON content type would need a CORS preflight a beacon can't do)
router.post('/', express.text({ type: '*/*', limit: '4kb' }), (req, res) => {
    let body;
    try { body = JSON.parse(req.body || '{}'); } catch { return res.status(400).end(); }
    const list = Array.isArray(body) ? body.slice(0, 10) : [body];
    const rows = [];
    for (const m of list) {
        const name = String(m?.name || '');
        const value = Number(m?.value);
        if (!Object.hasOwn(LIMITS, name) || !Number.isFinite(value) || value < 0 || value > 120000) continue;
        const page = String(m.page || '').replace(/[\r\n]/g, '').slice(0, 120);
        const conn = String(m.conn || '').replace(/[\r\n]/g, '').slice(0, 10);
        rows.push({ name, value, page, conn, mobile: m.mobile === true });
        if (value > LIMITS[name].poor) logger.warn(`[RUM] Poor ${name}=${name === 'CLS' ? value.toFixed(3) : Math.round(value)} on ${page} (${conn || 'unknown'} connection)`);
    }
    // The browser is already leaving the page: answer now, store afterwards
    if (rows.length && mongoose.connection.readyState === 1) Vital.insertMany(rows).catch(err => logger.warn(`[RUM] not stored: ${err.message}`));
    res.status(204).end();
});

const p75 = (values) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(0.75 * sorted.length))];
};

// GET /api/vitals — admin: p75 per metric over the last week, overall and on phones, and the slowest pages
router.get('/', authenticate, authorize('admin', 'superadmin'), async (req, res, next) => {
    try {
        const rows = await Vital.find({ at: { $gte: new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000) } })
            .sort({ $natural: -1 }).limit(MAX_READ).select('name value page mobile -_id').lean();
        const summary = Object.fromEntries(Object.entries(LIMITS).map(([name, limits]) => {
            const mine = rows.filter(r => r.name === name);
            const values = mine.map(r => r.value);
            return [name, {
                p75: p75(values), mobile: p75(mine.filter(r => r.mobile).map(r => r.value)),
                samples: values.length, poorVisits: values.filter(v => v > limits.poor).length, ...limits,
            }];
        }));
        const byPage = new Map();
        for (const r of rows) if (r.name === 'LCP') byPage.set(r.page, [...(byPage.get(r.page) || []), r.value]);
        const slowest = [...byPage].map(([page, values]) => ({ page, lcp: p75(values), samples: values.length }))
            .sort((a, b) => b.lcp - a.lcp).slice(0, 5);
        res.json({ summary, slowest, days: DAYS });
    } catch (error) {
        next(error);
    }
});

export default router;
