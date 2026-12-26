import React, { useEffect, useRef, useState } from 'react';

/**
 * List virtualisation without a library: the item's outer element always stays (so the scrollbar, grid and
 * keyboard order don't change), but its contents exist only while it is within about a screen of the
 * viewport. Images, videos and event handlers of a thousand-item list then cost what thirty do.
 *
 * Items whose height isn't fixed by CSS keep the height they last had; `estimate` is used before that.
 */
const callbacks = new WeakMap<Element, (near: boolean) => void>();
let observer: IntersectionObserver | null = null;
const observe = (el: Element, cb: (near: boolean) => void) => {
    observer ??= new IntersectionObserver(entries => entries.forEach(e => callbacks.get(e.target)?.(e.isIntersecting)), { rootMargin: '900px 0px' });
    callbacks.set(el, cb);
    observer.observe(el);
    return () => { observer?.unobserve(el); callbacks.delete(el); };
};

interface NearViewProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    as?: 'div' | 'tr' | 'li';
    /** Height in px before the item was ever shown; leave out when CSS fixes the size (grid cells) */
    estimate?: number;
    /** For table rows: how many columns the placeholder spans */
    columns?: number;
    /** Shown at once, for the items on the first screen */
    eager?: boolean;
    children: () => React.ReactNode;
}

export const NearView: React.FC<NearViewProps> = ({ as = 'div', estimate, columns, eager = false, children, style, ...rest }) => {
    const ref = useRef<HTMLDivElement>(null);
    const height = useRef(estimate);
    const [near, setNear] = useState(eager);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        return observe(el, isNear => {
            // Never take away what someone is typing in or has focused
            if (!isNear && el.contains(document.activeElement)) return;
            if (!isNear && estimate && el.offsetHeight) height.current = el.offsetHeight;
            setNear(isNear);
        });
    }, [estimate]);

    const Tag = as as 'div'; // the three tags take the same props
    const spacer = as === 'tr' ? <td colSpan={columns} style={{ height: height.current }} /> : null;
    return (
        <Tag ref={ref} {...rest} style={!near && as !== 'tr' && height.current ? { ...style, height: height.current } : style}>
            {near ? children() : spacer}
        </Tag>
    );
};
