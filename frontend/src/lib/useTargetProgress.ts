import { useEffect, type RefObject } from 'react';
import { cancelFrame, frame, useMotionValue, type MotionValue } from 'framer-motion';

/** Turns an element's page position into the scroll offset where progress starts or ends. */
type Edge = (top: number, height: number, viewport: number) => number;

interface Tracker { measure: () => void; apply: (y: number) => void }

const trackers = new Set<Tracker>();
let stop: (() => void) | undefined;

/** One scroll listener and one resize observer shared by every tracked element. */
const start = () => {
    let y = window.scrollY;
    const apply = () => trackers.forEach(t => t.apply(y));
    const measure = () => { trackers.forEach(t => t.measure()); frame.update(apply); };
    const onScroll = () => { y = window.scrollY; frame.update(apply); };
    // Any change of height above an element also changes the page height. Observer callbacks run right
    // after layout, so measuring here costs no extra one.
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', measure, { passive: true });
    return () => {
        ro.disconnect();
        cancelFrame(apply);
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', measure);
    };
};

/**
 * Scroll progress (0 to 1) of an element between two edges, like framer's useScroll({ target, offset }).
 * useScroll re-reads the element's box on every scroll frame, which adds up when many sections use it;
 * this reads the box only when the page changes size. Pass edges defined outside the component.
 */
export const useTargetProgress = (ref: RefObject<HTMLElement | null>, from: Edge, to: Edge): MotionValue<number> => {
    const progress = useMotionValue(0);
    useEffect(() => {
        let a = 0, b = 1;
        const tracker: Tracker = {
            measure: () => {
                const el = ref.current;
                if (!el) return;
                let top = 0;
                // offsetTop ignores transforms, so an element's own reveal motion can't skew its position
                for (let n: HTMLElement | null = el; n; n = n.offsetParent as HTMLElement | null) top += n.offsetTop;
                a = from(top, el.offsetHeight, window.innerHeight);
                b = to(top, el.offsetHeight, window.innerHeight);
            },
            apply: y => progress.set(b === a ? 0 : Math.min(1, Math.max(0, (y - a) / (b - a)))),
        };
        trackers.add(tracker);
        stop ??= start();
        tracker.measure();
        tracker.apply(window.scrollY);
        return () => {
            trackers.delete(tracker);
            if (!trackers.size) { stop?.(); stop = undefined; }
        };
    }, [ref, from, to, progress]);
    return progress;
};
