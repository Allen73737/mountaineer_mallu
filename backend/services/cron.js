import cron from 'node-cron';
import User from '../models/User.js';
import Event from '../models/Event.js';
import { sendEventReminderEmail } from './email.js';
import { notifyMany } from './notify.js';
import JobRun from '../models/JobRun.js';
import { parseEventStart, zonedTime, EVENT_TIMEZONE } from '../utils/eventDate.js';

// Calendar day [start, end) in the events' time zone, `offset` days from today
const zonedDay = (offset, now = new Date()) => {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: EVENT_TIMEZONE }).format(now).split('-').map(Number);
    return [zonedTime(y, m - 1, d + offset), zonedTime(y, m - 1, d + offset + 1)];
};

/**
 * Remind everyone going on an expedition that starts tomorrow: an in-app notification for every
 * participant, and an email unless they switched that trip's reminder off. Visitors who asked for a
 * reminder without registering get the email too.
 */
export const sendExpeditionReminders = async (now = new Date()) => {
    const [from, to] = zonedDay(1, now);
    // Event dates are free text ("Nov 15, 2026"), so they are parsed here rather than queried
    const events = (await Event.find().select('title date time location participants').lean())
        .filter(e => {
            const start = parseEventStart(e.date, e.time);
            return start && start >= from && start < to;
        });

    if (!events.length) return { events: 0, emails: 0 };

    await notifyMany(events.map(event => ({
        recipients: event.participants || [],
        type: 'system',
        title: `Tomorrow: ${event.title}`,
        body: `${event.date}${event.time ? ` · ${event.time}` : ''} · ${event.location}. Check your gear list and the weather tonight.`,
        link: `/events/${event._id}`,
    })));

    // One query for the people on all of tomorrow's events, instead of one per event
    const eventIds = events.map(e => e._id);
    const users = await User.find({
        $or: [
            { _id: { $in: events.flatMap(e => e.participants || []) } },
            { expeditionReminders: { $elemMatch: { eventId: { $in: eventIds }, enabled: true } } },
        ],
    }).select('name email expeditionReminders').lean();

    const jobs = [];
    for (const event of events) {
        const id = String(event._id);
        const participants = new Set((event.participants || []).map(String));
        for (const user of users) {
            const pref = (user.expeditionReminders || []).find(r => String(r.eventId) === id);
            const going = participants.has(String(user._id)) || pref?.enabled === true;
            if (!going || (pref && pref.enabled === false)) continue;
            jobs.push({ user, event });
        }
    }

    // Send in small parallel batches rather than strictly one at a time
    let sent = 0;
    for (let i = 0; i < jobs.length; i += 5) {
        const results = await Promise.allSettled(jobs.slice(i, i + 5).map(({ user, event }) =>
            sendEventReminderEmail(user.email, user.name, event.title, event.date, event.location)));
        results.forEach((r, k) => {
            if (r.status === 'fulfilled') sent++;
            else console.error(`Failed to send reminder for ${jobs[i + k].event.title}:`, r.reason?.message);
        });
    }
    return { events: events.length, emails: sent };
};

/**
 * True for exactly one caller per job and day. Every worker and server instance schedules the jobs, and
 * the first to claim the day runs it: nobody gets N emails, and a crashed worker doesn't take the job with it.
 */
export const claimDailyJob = async (name, now = new Date()) => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: EVENT_TIMEZONE }).format(now);
    try {
        await JobRun.create({ _id: `${name}:${day}` });
        return true;
    } catch (error) {
        if (error.code === 11000) return false;
        throw error;
    }
};

export const startCronJobs = () => {
    // Every day at 10:00 in the events' time zone
    cron.schedule('0 10 * * *', async () => {
        try {
            if (!await claimDailyJob('expedition-reminders')) return;
            const { events, emails } = await sendExpeditionReminders();
            console.log(`✅ Expedition reminders: ${events} event(s) tomorrow, ${emails} email(s) sent.`);
        } catch (error) {
            console.error('❌ Expedition reminder job failed:', error);
        }
    }, { timezone: EVENT_TIMEZONE });
};
