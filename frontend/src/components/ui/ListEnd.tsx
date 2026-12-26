import React, { useEffect, useRef } from 'react';

/** Goes under a list: asks for the next page a screen before the visitor reaches the end. */
export const ListEnd: React.FC<{ hasMore: boolean; loading: boolean; failed: boolean; onMore: () => void; className?: string }> = ({ hasMore, loading, failed, onMore, className = '' }) => {
    const ref = useRef<HTMLDivElement>(null);
    const more = useRef(onMore);
    more.current = onMore;

    // Watches afresh after every page, so a page too short to push this off screen still triggers the next one
    useEffect(() => {
        if (!hasMore || loading || failed || !ref.current) return;
        const io = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) more.current(); }, { rootMargin: '800px 0px' });
        io.observe(ref.current);
        return () => io.disconnect();
    }, [hasMore, loading, failed]);

    if (!hasMore) return null;
    return (
        <div ref={ref} className={`flex justify-center py-10 ${className}`} role="status" aria-live="polite">
            {failed || !loading ? (
                <button type="button" onClick={onMore} className="h-11 px-6 rounded-full border border-current/20 text-sm font-medium opacity-70 hover:opacity-100 transition-opacity">
                    {failed ? "Couldn't load more. Try again" : 'Load more'}
                </button>
            ) : (
                <span className="flex items-center gap-2 text-sm opacity-60">
                    {[0, 1, 2].map(i => <span key={i} className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" style={{ animationDelay: `${i * 160}ms` }} />)}
                    <span className="sr-only">Loading more</span>
                </span>
            )}
        </div>
    );
};
