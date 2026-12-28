import React, { useLayoutEffect, useRef } from 'react';

type RevealState = 'below' | 'in' | 'above';
type RevealFrom = 'up' | 'left' | 'right' | 'zoom' | 'tilt' | 'fade' | 'group';

interface Watch { enter: number; exit: number | undefined }

const watched = new WeakMap<Element, Watch>();
const observers = new Map<string, IntersectionObserver>();
const observerOf = new WeakMap<Element, IntersectionObserver>();

/**
 * How far from the top (share of the viewport) the bottom edge may get before the element leaves.
 * Tall blocks go earlier, otherwise only a sliver would still be on screen to be seen leaving.
 */
const exitLine = (height: number) => (height > window.innerHeight * 0.45 ? 0.36 : 0.2);

const observerFor = (enter: number, exit: number) => {
    const key = `${enter}|${exit}`;
    let io = observers.get(key);
    if (!io) {
        io = new IntersectionObserver(onChange, { rootMargin: `${-exit * 100}% 0px ${-enter * 100}% 0px` });
        observers.set(key, io);
    }
    return io;
};

const watch = (el: Element, height: number) => {
    const w = watched.get(el);
    if (!w) return;
    const io = observerFor(w.enter, w.exit ?? exitLine(height));
    if (observerOf.get(el) === io) return;
    observerOf.get(el)?.unobserve(el);
    observerOf.set(el, io);
    io.observe(el);
};

function onChange(entries: IntersectionObserverEntry[], io: IntersectionObserver) {
    for (const e of entries) {
        if (observerOf.get(e.target) !== io) continue;
        // display:none (e.g. the desktop half of a layout on a phone) reports an empty box
        if (!e.boundingClientRect.width && !e.boundingClientRect.height) continue;
        const root = e.rootBounds;
        const state: RevealState = e.isIntersecting ? 'in' : root && e.boundingClientRect.bottom <= root.top ? 'above' : 'below';
        const el = e.target as HTMLElement;
        if (el.dataset.reveal !== state) el.dataset.reveal = state;
        // Its height decides the exit line, and can change (accordions, rotation, late content)
        watch(el, e.boundingClientRect.height);
    }
}

interface RevealProps extends React.HTMLAttributes<HTMLDivElement> {
    /** Where it comes from. 'group' has no motion of its own: descendants marked `data-rv` move with its state. */
    from?: RevealFrom;
    /** Entry delay in ms, to overlap neighbours. Exits always go at once. */
    delay?: number;
    /** Share of the viewport (from the bottom) its top must pass to enter. 0 for the end of the page. */
    enter?: number;
    /** Share of the viewport (from the top) its bottom must pass to leave. Default depends on its height. */
    exit?: number;
}

/**
 * Scroll-triggered entry and exit, in both directions. An IntersectionObserver writes one of three states to
 * `data-reveal` (below / in / above the reading area) and index.css transitions between them, so it runs off the
 * main thread, never re-renders React and can turn round halfway. At rest it has no transform.
 */
export const Reveal = ({ from = 'up', delay = 0, enter = 0.1, exit, style, children, ...rest }: RevealProps) => {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        watched.set(el, { enter, exit });
        watch(el, 0);
        return () => {
            observerOf.get(el)?.unobserve(el);
            observerOf.delete(el);
            watched.delete(el);
        };
    }, [enter, exit]);

    return (
        <div ref={ref} data-reveal="below" data-from={from} style={delay ? { ...style, ['--rv-delay' as string]: `${delay}ms` } : style} {...rest}>
            {children}
        </div>
    );
};
