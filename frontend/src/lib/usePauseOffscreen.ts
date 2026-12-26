import { useEffect, useRef } from 'react';

/**
 * Marks the direct children of a container that are well outside the viewport with data-offscreen; index.css
 * pauses their looping CSS animations. They resume, from where they stopped, half a screen before returning.
 */
export const usePauseOffscreen = <T extends HTMLElement>() => {
    const ref = useRef<T>(null);
    useEffect(() => {
        const root = ref.current;
        if (!root) return;
        const io = new IntersectionObserver(entries => {
            entries.forEach(e => e.target.toggleAttribute('data-offscreen', !e.isIntersecting));
        }, { rootMargin: '50% 0px' });
        const watch = () => Array.from(root.children).forEach(el => io.observe(el));
        watch();
        // Lazy sections replace their placeholders after mount
        const mo = new MutationObserver(watch);
        mo.observe(root, { childList: true });
        return () => { io.disconnect(); mo.disconnect(); };
    }, []);
    return ref;
};
