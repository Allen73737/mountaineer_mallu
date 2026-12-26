import { resized } from '../../lib/img';
import React, { useEffect, useRef, useState } from 'react';
import { switchTheme } from '../../lib/themeSwitch';
import { motion, AnimatePresence, Variants } from 'framer-motion';
import { X, LogIn, UserPlus, Settings, LogOut, Moon, Sun, Monitor, ShieldAlert, CloudSnow, ArrowUpRight, Instagram, Mail, Search } from 'lucide-react';
import { useNavigate, Link, useLocation } from 'react-router-dom';
import { useStore } from '../../store/useStore';
import { useAuthStore } from '../../store/useAuthStore';
import { DynamicLogo } from '../ui/DynamicLogo';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useLenis } from '../ui/SmoothScrollProvider';
import { daySlides, nightSlides, sceneImages } from '../../data/peaks';
import { useTranslation } from 'react-i18next';
import { useCommandPalette } from '../site/CommandPalette';

// Menu previews only need to fill half the screen
const preview = (src: string) => src.replace('w=2560', 'w=1400');

const sideNavLinks = [
    { name: 'Mission', href: '/#mission', note: 'Why we climb', image: preview(sceneImages.missionDay.src) },
    { name: 'Stories', href: '/stories', note: 'Field notes', image: preview(daySlides[1].src) },
    { name: 'Events', href: '/events', note: 'Expeditions', image: preview(daySlides[2].src) },
    { name: 'Gallery', href: '/gallery', note: 'The reel', image: preview(daySlides[3].src) },
    { name: 'Community', href: '/community', note: 'Ropemates', image: preview(nightSlides[3].src) },
    { name: 'Provisions', href: '/shop', note: 'Gear', image: preview(daySlides[4].src) },
    { name: 'Core Team', href: '/team', note: 'The crew', image: preview(sceneImages.finaleDay.src) },
    { name: 'Legacy Reviews', href: '/reviews', note: 'Debriefs', image: preview(sceneImages.posterDay.src) },
    { name: 'Mission Control', href: '/contact', note: 'Base camp', image: preview(sceneImages.posterNight.src) },
];

const ThemeButton = ({ active, onClick, icon, label }: { active: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; icon: React.ReactNode; label: string }) => (
    <button
        onClick={onClick}
        className={`relative flex items-center justify-center gap-1.5 p-2.5 rounded-xl transition-colors duration-300 cursor-pointer ${active ? 'text-alpine-navy' : 'text-white/50 hover:text-white/85'}`}
        title={label}
        aria-label={label}
        aria-pressed={active}
    >
        {active && <motion.span layoutId="theme-pill" transition={{ type: 'spring', stiffness: 420, damping: 34 }} className="absolute inset-0 rounded-xl bg-white shadow-md" />}
        <span className="relative">{icon}</span>
    </button>
);

const EASE_CURTAIN = [0.76, 0, 0.24, 1] as const;
const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/**
 * Full-screen menu. A curtain wipes down over the page; the destinations rise line by line in large
 * serif type, and hovering one brings up its photograph on the right. Account and appearance
 * controls sit in the side column (below the links on phones). Closes with Escape, the close button
 * or any navigation; page scroll is paused while it is open.
 */
export const SidePanel = () => {
    const isSidebarOpen = useStore(s => s.isSidebarOpen);
    const setSidebarOpen = useStore(s => s.setSidebarOpen);
    const theme = useStore(s => s.theme);
    const setTheme = useStore(s => s.setTheme);
    const isSnowEffectEnabled = useStore(s => s.isSnowEffectEnabled);
    const toggleSnowEffect = useStore(s => s.toggleSnowEffect);
    const isLoggedIn = useAuthStore(s => s.isLoggedIn);
    const user = useAuthStore(s => s.user);
    const logoutAsync = useAuthStore(s => s.logoutAsync);
    const { lenis } = useLenis();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const location = useLocation();
    const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
    const [hovered, setHovered] = useState<number | null>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    // Previews are desktop only. The first shows with the curtain; the rest load once it has landed,
    // so opening stays smooth and phones never download photos they can't show
    const [wide] = useState(() => window.matchMedia('(min-width: 64rem)').matches);
    const [allPreviews, setAllPreviews] = useState(false);
    const close = () => requestAnimationFrame(() => setSidebarOpen(false));

    useEffect(() => {
        if (!isSidebarOpen || !wide || allPreviews) return;
        const id = setTimeout(() => setAllPreviews(true), 1100);
        return () => clearTimeout(id);
    }, [isSidebarOpen, wide, allPreviews]);

    // Keyboard focus moves into the menu, and back to where it was afterwards
    useEffect(() => {
        if (!isSidebarOpen) return;
        const before = document.activeElement as HTMLElement | null;
        closeRef.current?.focus({ preventScroll: true });
        return () => before?.focus?.({ preventScroll: true });
    }, [isSidebarOpen]);

    // Close on Escape, keep Tab inside the menu
    useEffect(() => {
        if (!isSidebarOpen) return;
        const onKey = (e: KeyboardEvent) => { 
            if (showLogoutConfirm) return; // the dialog on top handles its own keys
            if (e.key === 'Escape') { setSidebarOpen(false); return; }
            if (e.key !== 'Tab') return;
            const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('a[href], button') ?? []).filter(el => el.offsetParent !== null);
            if (!items.length) return;
            const first = items[0], last = items[items.length - 1], inside = panelRef.current?.contains(document.activeElement);
            if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isSidebarOpen, setSidebarOpen, showLogoutConfirm]);

    // Freeze the page underneath while the curtain is down
    useEffect(() => {
        if (!isSidebarOpen) return;
        lenis?.stop();
        const prevOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
        return () => {
            lenis?.start();
            document.documentElement.style.overflow = prevOverflow;
        };
    }, [isSidebarOpen, lenis]);

    useEffect(() => { if (!isSidebarOpen) setHovered(null); }, [isSidebarOpen]);

    const listVars: Variants = { show: { transition: { staggerChildren: 0.055, delayChildren: 0.38 } } };
    const lineVars: Variants = {
        hidden: { y: '115%' },
        show: { y: '0%', transition: { duration: 0.9, ease: EASE_OUT } },
    };
    const fadeVars: Variants = {
        hidden: { opacity: 0, y: 16 },
        show: { opacity: 1, y: 0, transition: { duration: 0.8, ease: EASE_OUT, delay: 0.75 } },
    };

    const currentIndex = sideNavLinks.findIndex(l => l.href === location.pathname);
    const shown = hovered ?? (currentIndex >= 0 ? currentIndex : 0);

    const sideColumn = (
        <motion.div variants={fadeVars} className="flex flex-col gap-4 w-full">
            {/* Search lives here on phones, where the top bar has no room for it */}
            <button
                type="button"
                onClick={() => { close(); setTimeout(() => useCommandPalette.getState().setOpen(true), 250); }}
                className="sm:hidden flex items-center gap-3 h-11 px-4 rounded-full border border-white/15 bg-white/[0.04] text-white/70 text-sm"
            >
                <Search size={15} /> {t('app.search.placeholder')}
            </button>
            {isLoggedIn && user ? (
                <div className="rounded-[1.5rem] border border-white/12 bg-white/[0.045] p-4 sm:p-5">
                    <div className="flex items-center gap-4">
                        <span className="relative shrink-0">
                            {user.avatar ? (
                                <img loading="lazy" decoding="async" src={resized(user.avatar, 128)} alt="" className="w-14 h-14 rounded-full object-cover ring-2 ring-alpine-glacier/35 ring-offset-2 ring-offset-[#061A31] dark:ring-offset-[#05070C]" />
                            ) : (
                                <span className="w-14 h-14 rounded-full bg-gradient-to-tr from-alpine-blue to-alpine-glacier grid place-items-center font-serif text-2xl text-alpine-navy ring-2 ring-alpine-glacier/35 ring-offset-2 ring-offset-[#061A31] dark:ring-offset-[#05070C]">{user.name.charAt(0)}</span>
                            )}
                            <span className="absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full bg-emerald-400 ring-[3px] ring-[#061A31] dark:ring-[#05070C]" aria-hidden="true" />
                        </span>
                        <div className="min-w-0 flex-1">
                            <p className="font-mono text-[10px] uppercase tracking-[0.28em] text-white/45 flex items-center gap-2">
                                Signed in <span className="w-1 h-1 rounded-full bg-white/30" /> <span className="text-alpine-sunrise">{user.role}</span>
                            </p>
                            <p className="font-serif text-[1.65rem] sm:text-3xl leading-[1.1] text-white truncate mt-0.5">{user.name}</p>
                            {user.email && <p className="text-xs text-white/45 truncate">{user.email}</p>}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2 mt-4">
                        <Link to="/portal" onClick={close} className="flex items-center justify-center gap-2 py-3 rounded-full bg-white text-alpine-navy text-sm font-semibold hover:bg-alpine-glacier transition-colors">
                            <Settings size={15} /> Portal
                        </Link>
                        {(user.role === 'Admin' || user.role === 'SuperAdmin') ? (
                            <Link to="/summit-control-panel" onClick={close} className="flex items-center justify-center gap-2 py-3 rounded-full border border-white/25 text-white text-sm font-semibold hover:bg-white/10 transition-colors">
                                <ShieldAlert size={15} /> Admin
                            </Link>
                        ) : (
                            <button onClick={() => setShowLogoutConfirm(true)} className="flex items-center justify-center gap-2 py-3 rounded-full border border-white/25 text-white text-sm font-semibold hover:bg-red-500/15 hover:border-red-400/40 hover:text-red-200 transition-colors cursor-pointer">
                                <LogOut size={15} /> Sign out
                            </button>
                        )}
                    </div>
                    {(user.role === 'Admin' || user.role === 'SuperAdmin') && (
                        <button onClick={() => setShowLogoutConfirm(true)} className="mt-2 w-full flex items-center justify-center gap-2 py-2.5 rounded-full text-white/55 text-sm font-semibold hover:bg-red-500/10 hover:text-red-200 transition-colors cursor-pointer">
                            <LogOut size={14} /> Sign out
                        </button>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-2">
                    <Link to="/login" onClick={close} className="flex items-center justify-center gap-2 py-3 rounded-full bg-white text-alpine-navy text-sm font-semibold hover:bg-alpine-sunrise transition-colors">
                        <LogIn size={15} /> Log in
                    </Link>
                    <Link to="/signup" onClick={close} className="flex items-center justify-center gap-2 py-3 rounded-full border border-white/25 text-white text-sm font-semibold hover:bg-white/10 transition-colors">
                        <UserPlus size={15} /> Join
                    </Link>
                </div>
            )}

            <div className="flex items-center justify-between gap-4 pt-4 border-t border-white/10">
                <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-white/45">Appearance</span>
                <div className="grid grid-cols-4 gap-1 bg-white/[0.06] border border-white/10 p-1 rounded-2xl">
                    <ThemeButton active={theme === 'light'} onClick={e => switchTheme('light', setTheme, { x: e.clientX, y: e.clientY })} icon={<Sun size={15} />} label="Light" />
                    <ThemeButton active={theme === 'dark'} onClick={e => switchTheme('dark', setTheme, { x: e.clientX, y: e.clientY })} icon={<Moon size={15} />} label="Dark" />
                    <ThemeButton active={theme === 'system'} onClick={e => switchTheme('system', setTheme, { x: e.clientX, y: e.clientY })} icon={<Monitor size={15} />} label="System" />
                    <ThemeButton active={isSnowEffectEnabled} onClick={() => toggleSnowEffect()} icon={<CloudSnow size={15} />} label="Snow" />
                </div>
            </div>
        </motion.div>
    );

    return (
        <>
        <AnimatePresence>
            {isSidebarOpen && (
                <motion.div
                    key="menu"
                    ref={panelRef}
                    role="dialog"
                    aria-modal="true"
                    aria-label="Main menu"
                    data-lenis-prevent
                    initial={{ clipPath: 'inset(0% 0% 100% 0%)' }}
                    animate={{ clipPath: 'inset(0% 0% 0% 0%)', transition: { duration: 0.85, ease: EASE_CURTAIN } }}
                    exit={{ clipPath: 'inset(100% 0% 0% 0%)', transition: { duration: 0.7, ease: EASE_CURTAIN } }}
                    className="fixed inset-0 z-[110] bg-[#061A31] dark:bg-[#05070C] text-white overflow-y-auto overscroll-contain"
                >
                    {/* Preview photographs (desktop): the hovered destination fills the right half */}
                    {wide && <div aria-hidden="true" className="hidden lg:block absolute inset-y-0 right-0 w-[42%] overflow-hidden">
                        <motion.div
                            className="absolute inset-0"
                            initial={{ clipPath: 'inset(100% 0% 0% 0%)' }}
                            animate={{ clipPath: 'inset(0% 0% 0% 0%)', transition: { duration: 1.1, ease: EASE_CURTAIN, delay: 0.25 } }}
                        >
                            {sideNavLinks.map((link, i) => (allPreviews || i === shown) && (
                                <motion.img
                                    key={link.name}
                                    src={link.image}
                                    alt=""
                                    decoding="async"
                                    initial={false}
                                    animate={{ opacity: i === shown ? 1 : 0, scale: i === shown ? 1 : 1.12 }}
                                    transition={{ opacity: { duration: 0.6 }, scale: { duration: 1.4, ease: EASE_OUT } }}
                                    className="absolute inset-0 w-full h-full object-cover"
                                />
                            ))}
                            <div className="absolute inset-0 bg-gradient-to-r from-[#061A31] dark:from-[#05070C] via-[#061A31]/30 dark:via-[#05070C]/30 to-transparent" />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/30" />
                            <AnimatePresence mode="wait">
                                <motion.p
                                    key={shown}
                                    initial={{ opacity: 0, y: 12 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -12 }}
                                    transition={{ duration: 0.45, ease: EASE_OUT }}
                                    className="absolute right-10 bottom-10 font-mono text-[11px] uppercase tracking-[0.35em] text-white/80"
                                >
                                    {String(shown + 1).padStart(2, '0')} · {sideNavLinks[shown].note}
                                </motion.p>
                            </AnimatePresence>
                        </motion.div>
                    </div>}

                    <motion.div initial="hidden" animate="show" className="relative min-h-full flex flex-col px-5 sm:px-8 md:px-12 pt-5 md:pt-7 pb-8">
                        {/* Header */}
                        <motion.div variants={{ hidden: { opacity: 0 }, show: { opacity: 1, transition: { delay: 0.45, duration: 0.6 } } }} className="flex items-center justify-between shrink-0">
                            <Link to="/" onClick={close} aria-label="Home" className="inline-flex">
                                <DynamicLogo className="h-7 md:h-8" showText={true} forceWhiteText={true} />
                            </Link>
                            <button
                                ref={closeRef}
                                onClick={close}
                                aria-label="Close menu"
                                className="group inline-flex items-center gap-3 pl-5 pr-1.5 py-1.5 rounded-full border border-white/20 hover:border-white/50 text-xs font-bold uppercase tracking-[0.2em] bg-[#061A31]/40 dark:bg-black/40 backdrop-blur-md transition-colors cursor-pointer"
                            >
                                Close
                                <span className="grid place-items-center w-9 h-9 rounded-full bg-white text-alpine-navy transition-transform duration-500 group-hover:rotate-90"><X size={16} /></span>
                            </button>
                        </motion.div>

                        <div className="flex-1 flex flex-col lg:flex-row lg:items-end gap-10 lg:gap-16 mt-8 md:mt-10 lg:w-[58%]">
                            {/* Destinations */}
                            <motion.nav variants={listVars} aria-label="Main" className="flex-1 flex flex-col justify-center" onMouseLeave={() => setHovered(null)}>
                                {sideNavLinks.map((link, i) => {
                                    const isRoute = !link.href.includes('#');
                                    const dim = hovered !== null && hovered !== i;
                                    const content = (
                                        <span className="flex items-baseline gap-3 md:gap-5 py-[0.12em]">
                                            <span className="font-mono text-[10px] md:text-xs text-alpine-sunrise/80 tabular-nums w-6 shrink-0">{String(i + 1).padStart(2, '0')}</span>
                                            <span className="block overflow-hidden pb-[0.08em] -mb-[0.08em] transition-[translate] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/link:translate-x-3">
                                                <motion.span variants={lineVars} className="block whitespace-nowrap font-serif leading-[1.02] tracking-[-0.02em] text-[clamp(2rem,min(6.4vh,7vw),5rem)] group-hover/link:italic">
                                                    {link.name}
                                                </motion.span>
                                            </span>
                                            <ArrowUpRight className="w-5 h-5 md:w-7 md:h-7 self-center opacity-0 -translate-x-2 group-hover/link:opacity-100 group-hover/link:translate-x-0 transition duration-500 text-alpine-sunrise" />
                                        </span>
                                    );
                                    const cls = `group/link block w-fit transition-opacity duration-500 ${dim ? 'opacity-30' : 'opacity-100'} ${i === currentIndex ? 'text-alpine-sunrise' : ''}`;
                                    const hover = { onMouseEnter: () => setHovered(i), onFocus: () => setHovered(i) };
                                    return isRoute ? (
                                        <Link key={link.name} to={link.href} onClick={close} className={cls} {...hover}>{content}</Link>
                                    ) : (
                                        <a key={link.name} href={link.href} onClick={close} className={cls} {...hover}>{content}</a>
                                    );
                                })}
                            </motion.nav>

                            {/* Account + appearance: under the links on phones, beside them on desktop */}
                            <div className="w-full lg:w-[300px] shrink-0">{sideColumn}</div>
                        </div>

                        {/* Footer strip */}
                        <motion.div variants={fadeVars} className="mt-10 pt-5 border-t border-white/10 flex flex-wrap items-center justify-between gap-4 lg:w-[58%] font-mono text-[10px] uppercase tracking-[0.3em] text-white/45">
                            <span>47.42°N 10.98°E · Garmisch base camp</span>
                            <span className="flex items-center gap-4">
                                <a href="https://www.instagram.com/mountaineermallu/" target="_blank" rel="noreferrer" aria-label="Instagram" className="hover:text-white transition-colors"><Instagram size={16} /></a>
                                <a href="mailto:info@mountaineermallu.com" aria-label="Email" className="hover:text-white transition-colors"><Mail size={16} /></a>
                            </span>
                        </motion.div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
        <ConfirmDialog
            isOpen={showLogoutConfirm}
            title="Secure Sign Out"
            description="Are you sure you want to end your current session?"
            confirmText="Sign Out"
            cancelText="Cancel"
            icon="logout"
            onConfirm={async () => {
                await logoutAsync();
                setShowLogoutConfirm(false);
                setSidebarOpen(false);
                navigate('/');
            }}
            onCancel={() => setShowLogoutConfirm(false)}
        />
        </>
    );
};
