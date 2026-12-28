import NodeCache from 'node-cache';
import { createClient } from 'redis';

// ─── L1 In-Memory Cache (Ultra-fast, ~0.1ms access) ───────────────────────────
const l1Cache = new NodeCache({ stdTTL: 60, checkperiod: 60, maxKeys: 2000 }); // bounded: random query strings can't grow it forever
// Identical requests already being answered: the rest wait for that one answer
const inFlight = new Map();
let epoch = 0; // goes up on every invalidation
/** Changes whenever cached content was invalidated; lets other caches notice (utils/renderPage.js). */
export const cacheEpoch = () => epoch;
const L1_MAX_TTL = 60; // other cluster workers can't be purged directly, so their copies expire quickly

// ─── L2 Distributed Redis Cache (Cluster-shared across all workers) ───────────
let redisClient = null;
let isRedisReady = false;

if (process.env.REDIS_URL) {
    try {
        redisClient = createClient({
            url: process.env.REDIS_URL,
            // Give up after a few tries so an unreachable Redis doesn't reconnect forever; L1 memory cache keeps working
            socket: { reconnectStrategy: (retries) => (retries > 3 ? false : Math.min(retries * 200, 2000)) },
        });
        redisClient.on('ready', () => {
            isRedisReady = true;
        });
        redisClient.on('error', () => {
            isRedisReady = false;
        });
        redisClient.connect().catch(() => {
            isRedisReady = false;
        });
    } catch {
        isRedisReady = false;
    }
}

const sendCached = (res, json, source) => {
    res.setHeader('X-Cache', source);
    return res.type('json').send(json);
};

/**
 * Enterprise Dual-Tier Cache Middleware (L1 Memory + L2 Redis)
 * @param {number} ttlSeconds Time-to-live in seconds (default: 300)
 */
export const cacheMiddleware = (ttlSeconds = 300) => {
    return async (req, res, next) => {
        // Only cache idempotent GET requests
        if (req.method !== 'GET') {
            return next();
        }

        // Do not cache authenticated user-specific requests
        if (req.headers.authorization || req.originalUrl.includes('/me') || req.originalUrl.includes('/admin')) {
            return next();
        }

        const cacheKey = `cache:${req.originalUrl || req.url}`;

        // 1. Check L1 In-Memory Cache
        const l1Data = l1Cache.get(cacheKey);
        if (l1Data) {
            return sendCached(res, l1Data, 'HIT-L1');
        }

        // 2. Check L2 Redis Cache (if online)
        if (isRedisReady && redisClient?.isOpen) {
            try {
                const redisData = await redisClient.get(cacheKey);
                if (redisData) {
                    // Populate L1 for subsequent instant hits (throws when full, which must not cost us the hit)
                    try { l1Cache.set(cacheKey, redisData, Math.min(ttlSeconds, L1_MAX_TTL)); } catch { /* full */ }
                    return sendCached(res, redisData, 'HIT-L2');
                }
            } catch {
                // Non-blocking fallback to origin
            }
        }

        // 3. Someone else is already fetching this: share their answer instead of asking the database again,
        // so a popular list expiring under load costs one query rather than one per visitor
        const running = inFlight.get(cacheKey);
        if (running) {
            const shared = await running;
            if (shared) return sendCached(res, shared, 'SHARED');
            return next(); // theirs failed; try on our own
        }
        let settle;
        const answer = new Promise(resolve => { settle = resolve; });
        inFlight.set(cacheKey, answer);
        const finish = (value) => {
            if (inFlight.get(cacheKey) === answer) inFlight.delete(cacheKey);
            settle(value);
        };
        res.on('close', () => finish(null)); // no-op when already answered
        const startedIn = epoch;

        // 4. Cache Miss: Intercept response
        const originalJson = res.json.bind(res);
        res.json = (body) => {
            // An error must not stick in a CDN or browser under the public caching set for these routes
            if (res.statusCode >= 400) res.setHeader('Cache-Control', 'no-store');
            if (res.statusCode >= 200 && res.statusCode < 300) {
                try {
                    // Cache the JSON text the client receives, not live Mongoose documents: hits are sent as they
                    // are, without cloning and serialising the list again
                    const serialized = JSON.stringify(body);
                    finish(serialized);
                    // Something was saved while this was being read, so it may already be out of date: don't keep it
                    if (epoch !== startedIn) throw new Error('stale');
                    // Populate L2 Redis asynchronously (first: a full L1 throws)
                    if (isRedisReady && redisClient?.isOpen) {
                        redisClient.set(cacheKey, serialized, { EX: ttlSeconds }).catch(() => {});
                    }
                    l1Cache.set(cacheKey, serialized, Math.min(ttlSeconds, L1_MAX_TTL));
                } catch { /* not cacheable: still send it */ }
            }
            finish(null);
            res.setHeader('X-Cache', 'MISS');
            return originalJson(body);
        };

        next();
    };
};

const CACHED_RESOURCES = ['stories', 'events', 'gallery', 'pillars', 'reviews', 'merchandise', 'community'];

/** A successful write to a cached resource drops its cached lists before the response goes out, so the next read is fresh. */
export const invalidateOnWrite = (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const resource = req.originalUrl.startsWith('/api/ai/gallery-tag')
        ? 'gallery'
        : CACHED_RESOURCES.find(r => req.originalUrl.startsWith(`/api/${r}`));
    if (!resource) return next();
    // Posts, replies and reactions don't change the cached group list
    if (resource === 'community' && req.originalUrl.includes('/posts')) return next();
    const json = res.json.bind(res);
    res.json = (body) => {
        if (res.statusCode >= 400) return json(body);
        const jobs = [clearCache(`/api/${resource}`)];
        if (resource !== 'reviews') jobs.push(clearCache('/api/search'));
        Promise.all(jobs).finally(() => json(body));
        return res;
    };
    next();
};

/**
 * Clear cached keys matching an optional pattern
 * @param {string} [keyPattern] Substring or pattern to match (e.g., 'stories', 'events')
 */
export const clearCache = async (keyPattern) => {
    epoch++;
    // Reads already under way may hold the old data: later visitors start a fresh one
    inFlight.clear();
    // Purge from L1
    if (keyPattern) {
        const keys = l1Cache.keys();
        keys.forEach((k) => {
            if (k.includes(keyPattern)) {
                l1Cache.del(k);
            }
        });
    } else {
        l1Cache.flushAll();
    }

    // Purge from L2 Redis
    if (isRedisReady && redisClient?.isOpen) {
        try {
            const pattern = keyPattern ? `cache:*${keyPattern}*` : 'cache:*';
            // SCAN rather than KEYS, which blocks the shared Redis while it walks every key
            for await (const found of redisClient.scanIterator({ MATCH: pattern, COUNT: 200 })) {
                const keys = [].concat(found);
                if (keys.length) await redisClient.del(keys);
            }
        } catch {
            // Non-fatal
        }
    }
};
