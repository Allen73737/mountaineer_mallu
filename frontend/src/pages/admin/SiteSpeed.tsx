import React, { useEffect, useState } from 'react';
import { vitalsApi, type VitalsSummary } from '../../lib/api';
import { Panel, PanelTitle } from '../../components/console/ConsoleKit';
import { Skeleton } from '../../components/ui/Skeleton';

const METRICS = [
    { key: 'LCP', label: 'Main content appears' },
    { key: 'INP', label: 'Reaction to a tap' },
    { key: 'CLS', label: 'Layout movement' },
    { key: 'FCP', label: 'First thing visible' },
    { key: 'TTFB', label: 'Server answers' },
] as const;

const show = (key: string, v: number | null) => (v === null ? '—' : key === 'CLS' ? v.toFixed(2) : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const tone = (v: number | null, m: { good: number; poor: number }) =>
    v === null ? { text: 'text-[var(--mm-ink)]', word: 'No visits yet' }
        : v <= m.good ? { text: 'text-emerald-300', word: 'Good' }
            : v <= m.poor ? { text: 'text-amber-300', word: 'Could be faster' }
                : { text: 'text-red-300', word: 'Slow' };

/** How fast the site really is for visitors, measured in their own browsers over the last week. */
export const SiteSpeed: React.FC = () => {
    const [data, setData] = useState<VitalsSummary | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => { vitalsApi.get().then(setData).catch(() => setFailed(true)); }, []);
    if (failed) return null; // an extra, not worth an error card on the overview

    return (
        <Panel className="p-5 md:p-7 mm-rise" style={{ animationDelay: '360ms' }}>
            <PanelTitle eyebrow="Last 7 days, real visitors" title={<>Site <em>speed</em></>} />
            <div className="grid grid-cols-2 md:grid-cols-5 gap-x-4 gap-y-6">
                {METRICS.map(({ key, label }) => {
                    if (!data) return <Skeleton key={key} className="h-20 rounded-xl" />;
                    const m = data.summary[key];
                    const look = tone(m.p75, m);
                    return (
                        <div key={key} title={`${m.samples} measurements. 3 out of 4 visits were at least this fast.`}>
                            <p className="text-xs mm-faint">{label}</p>
                            <p className={`mm-num text-2xl font-light mt-1 ${look.text}`}>{show(key, m.p75)}</p>
                            <p className="text-xs mm-faint mt-1">{look.word}{m.mobile !== null && ` · phones ${show(key, m.mobile)}`}</p>
                        </div>
                    );
                })}
            </div>
            {!!data?.slowest.length && (
                <div className="mt-6 pt-5 border-t border-[var(--mm-line)]">
                    <p className="text-xs mm-faint mb-3">Slowest pages</p>
                    <ul className="space-y-2">
                        {data.slowest.map(p => (
                            <li key={p.page} className="flex justify-between gap-4 text-sm">
                                <span className="truncate text-[var(--mm-ink)]">{p.page || '/'}</span>
                                <span className="mm-num mm-faint shrink-0">{show('LCP', p.lcp)} · {p.samples} visit{p.samples === 1 ? '' : 's'}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </Panel>
    );
};
