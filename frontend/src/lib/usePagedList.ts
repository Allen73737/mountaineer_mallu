import { useCallback, useEffect, useRef, useState } from 'react';

interface Page<T> { items: T[]; pages: number }

/**
 * A list fetched one page at a time (see components/ui/ListEnd for the part that asks for the next page).
 * The next page is worked out from how many items are on screen, and items already shown are skipped, so
 * deleting or adding entries in between neither skips nor repeats any.
 */
export const usePagedList = <T extends { _id?: string }>(load: (page: number) => Promise<Page<T>>, limit: number, deps: unknown[] = []) => {
    const [items, setItems] = useState<T[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const [hasMore, setHasMore] = useState(false);
    const run = useRef(0); // a reload makes answers to older requests irrelevant
    const busy = useRef(false);
    const latest = useRef({ items, load });
    latest.current = { items, load };

    const reload = useCallback(async () => {
        const mine = ++run.current;
        busy.current = false;
        setLoadingMore(false);
        setMoreFailed(false);
        setError(null);
        try {
            const first = await latest.current.load(1);
            if (mine !== run.current) return;
            setItems(first.items);
            setHasMore(first.pages > 1);
        } catch (err: any) {
            if (mine === run.current) setError(err?.message || 'Could not load this list.');
        } finally {
            if (mine === run.current) setLoading(false);
        }
    }, []);

    const loadMore = useCallback(async () => {
        if (busy.current) return;
        busy.current = true;
        const mine = run.current;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const known = new Set(latest.current.items.map(i => i._id));
            let page = Math.floor(latest.current.items.length / limit) + 1;
            for (;;) {
                const next = await latest.current.load(page);
                if (mine !== run.current) return;
                const fresh = next.items.filter(i => !known.has(i._id));
                if (fresh.length) setItems(prev => [...prev, ...fresh.filter(f => !prev.some(p => p._id === f._id))]);
                setHasMore(page < next.pages);
                if (fresh.length || page >= next.pages) break;
                page++; // everything on that page was already shown
            }
        } catch {
            if (mine === run.current) setMoreFailed(true);
        } finally {
            if (mine === run.current) { busy.current = false; setLoadingMore(false); }
        }
    }, [limit]);

    useEffect(() => {
        setLoading(true);
        reload();
        return () => { run.current++; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    return { items, setItems, loading, error, reload, loadMore, loadingMore, moreFailed, hasMore };
};
