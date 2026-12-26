import Event from '../models/Event.js';
import User from '../models/User.js';
import { uploadToCloudinary, uploadUrlToCloudinary } from '../services/cloudinary.js';
import { sendEventRegistrationEmail, sendEmail } from '../services/email.js';
import { notify } from '../services/notify.js';
import { enqueue } from '../services/jobQueue.js';
import { paginate } from '../utils/paginate.js';

// GET /api/events
export const listEvents = async (req, res, next) => {
    try {
        const { page, limit, skip } = paginate(req.query, 10, 50);

        const [events, total] = await Promise.all([
            Event.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Event.countDocuments()
        ]);

        res.json({
            events: events.map(e => ({ ...e, id: e._id, slotsLeft: e.totalSlots - (e.participants?.length || 0) })),
            pagination: { page, limit, total, pages: Math.ceil(total / limit) }
        });
    } catch (error) {
        next(error);
    }
};

// GET /api/events/:id
export const getEvent = async (req, res, next) => {
    try {
        const event = await Event.findById(req.params.id).populate('participants', 'name avatar'); // public endpoint: never expose participants' emails
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        res.json({ event });
    } catch (error) {
        next(error);
    }
};

// POST /api/events
export const createEvent = async (req, res, next) => {
    try {
        const { title, date, time, location, difficulty, totalSlots, type, description, whatsappGroupUrl, ticketUrl, category } = req.body;

        let imageUrl = req.body.image || '';
        if (req.file) {
            const result = await uploadToCloudinary(req.file.buffer, {
                folder: 'mountaineer-mallu/events',
                transformation: [
                    { width: 1600, crop: 'limit' },
                    { quality: 'auto', fetch_format: 'auto' }
                ]
            });
            imageUrl = result.secure_url;
        } else if (req.body.unsplashUrl) {
            const result = await uploadUrlToCloudinary(req.body.unsplashUrl, {
                folder: 'mountaineer-mallu/events',
                transformation: [
                    { width: 1600, crop: 'limit' },
                    { quality: 'auto', fetch_format: 'auto' }
                ]
            });
            imageUrl = result.secure_url;
        }

        const event = await Event.create({
            title, date, time, location, difficulty,
            totalSlots: parseInt(totalSlots),
            type, description, image: imageUrl,
            whatsappGroupUrl, ticketUrl, category,
            createdBy: req.user._id
        });

        res.status(201).json({ message: 'Event created.', event });
    } catch (error) {
        next(error);
    }
};

// PUT /api/events/:id
export const updateEvent = async (req, res, next) => {
    try {
        // Only editable fields: multipart bodies skip the global sanitizer, so never pass one straight to the database
        const EDITABLE = ['title', 'date', 'time', 'location', 'difficulty', 'totalSlots', 'type', 'description', 'category', 'whatsappGroupUrl', 'ticketUrl', 'image'];
        const updates = Object.fromEntries(EDITABLE.filter(k => req.body[k] !== undefined).map(k => [k, req.body[k]]));
        if (updates.totalSlots) updates.totalSlots = parseInt(updates.totalSlots);

        if (req.file) {
            const result = await uploadToCloudinary(req.file.buffer, {
                folder: 'mountaineer-mallu/events',
                transformation: [{ width: 1600, crop: 'limit' }, { quality: 'auto', fetch_format: 'auto' }]
            });
            updates.image = result.secure_url;
        } else if (req.body.unsplashUrl) {
            const result = await uploadUrlToCloudinary(req.body.unsplashUrl, {
                folder: 'mountaineer-mallu/events',
                transformation: [{ width: 1600, crop: 'limit' }, { quality: 'auto', fetch_format: 'auto' }]
            });
            updates.image = result.secure_url;
        }

        const event = await Event.findByIdAndUpdate(req.params.id, updates, { new: true, runValidators: true });
        if (!event) return res.status(404).json({ error: 'Event not found.' });

        res.json({ message: 'Event updated.', event });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/events/:id
export const deleteEvent = async (req, res, next) => {
    try {
        const event = await Event.findByIdAndDelete(req.params.id);
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        res.json({ message: 'Event deleted.' });
    } catch (error) {
        next(error);
    }
};

// POST /api/events/:id/register
export const registerForEvent = async (req, res, next) => {
    try {
        // Checked and booked in one database step, so two people can't take the last place at the same moment
        const event = await Event.findOneAndUpdate(
            {
                _id: req.params.id,
                participants: { $ne: req.user._id },
                $expr: { $lt: [{ $size: { $ifNull: ['$participants', []] } }, '$totalSlots'] }
            },
            { $push: { participants: req.user._id } },
            { new: true }
        );
        if (!event) {
            const existing = await Event.findById(req.params.id).select('participants');
            if (!existing) return res.status(404).json({ error: 'Event not found.' });
            return res.status(400).json({
                error: existing.participants.includes(req.user._id)
                    ? 'Already registered for this event.'
                    : 'Event is full. No slots available.'
            });
        }

        // Add to user's expedition reminders
        // ($addToSet can't spot a duplicate here: every reminder gets its own _id)
        await User.updateOne(
            { _id: req.user._id, 'expeditionReminders.eventId': { $ne: event._id } },
            { $push: { expeditionReminders: { eventId: event._id, enabled: true } } }
        );

        notify(req.user._id, {
            type: 'event_registered',
            title: `You're roped in: ${event.title}`,
            body: `${event.date} · ${event.location}. Add it to your calendar from the trip page.`,
            link: `/events/${event._id}`
        });

        // Confirmation email goes out in the background; the response doesn't wait on the mail provider
        const { email, name } = req.user;
        enqueue(`registration-email:${event._id}`, () => sendEventRegistrationEmail(email, name, event.title, event.date, event.location));

        res.json({ message: 'Registered successfully.', event });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/events/:id/unregister
export const unregisterFromEvent = async (req, res, next) => {
    try {
        // Removes only this person, so someone booking or cancelling at the same moment is left alone
        const event = await Event.findOneAndUpdate(
            { _id: req.params.id, participants: req.user._id },
            { $pull: { participants: req.user._id } },
            { new: true }
        );
        if (!event) {
            const exists = await Event.exists({ _id: req.params.id });
            return exists
                ? res.status(400).json({ error: 'Not registered for this event.' })
                : res.status(404).json({ error: 'Event not found.' });
        }

        // Remove from user's expedition reminders
        await User.findByIdAndUpdate(req.user._id, {
            $pull: { expeditionReminders: { eventId: event._id } }
        });

        res.json({ message: 'Unregistered successfully.', event });
    } catch (error) {
        next(error);
    }
};

const csvCell = (v) => {
    const s = v == null ? '' : String(v);
    // Neutralise spreadsheet formulas and quote everything
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
};

// GET /api/events/:id/participants.csv — admin
export const exportParticipants = async (req, res, next) => {
    try {
        const event = await Event.findById(req.params.id).populate('participants', 'name email phone createdAt');
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        const rows = [['Name', 'Email', 'Phone', 'Member since']].concat(
            event.participants.map(p => [p.name, p.email, p.phone || '', p.createdAt ? new Date(p.createdAt).toISOString().slice(0, 10) : ''])
        );
        const csv = '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');
        const fileName = `${event.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'expedition'}-participants.csv`;
        res.set('Content-Type', 'text/csv; charset=utf-8');
        res.set('Content-Disposition', `attachment; filename="${fileName}"`);
        res.send(csv);
    } catch (error) {
        next(error);
    }
};

// POST /api/events/:id/message — admin: { subject, message, channels: { email, notification } }
export const messageParticipants = async (req, res, next) => {
    try {
        const { subject, message, channels = { email: true, notification: true } } = req.body;
        if (!subject?.trim() || !message?.trim()) return res.status(400).json({ error: 'Subject and message are required.' });
        if (subject.length > 150 || message.length > 5000) return res.status(400).json({ error: 'Message is too long.' });

        const event = await Event.findById(req.params.id).populate('participants', 'name email');
        if (!event) return res.status(404).json({ error: 'Event not found.' });
        if (!event.participants.length) return res.status(400).json({ error: 'Nobody is registered yet.' });

        if (channels.notification !== false) {
            notify(event.participants.map(p => p._id), {
                type: 'event_message', actor: req.user._id,
                title: `${event.title}: ${subject.trim()}`,
                body: message.trim(),
                link: `/events/${event._id}`
            });
        }

        let emailed = 0;
        if (channels.email !== false) {
            const escapeHtml = (t) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
            // One background job per recipient: the admin gets an answer at once, and a failed address is retried on its own
            for (const p of event.participants) {
                if (!p.email) continue;
                enqueue(`event-message:${event._id}`, async () => {
                    const ok = await sendEmail(
                        p.email,
                        `${event.title} — ${subject.trim()}`,
                        `Hi ${p.name},\n\n${message.trim()}\n\n— Mountaineer Mallu`,
                        `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;color:#08284C"><p>Hi ${escapeHtml(p.name)},</p><p style="white-space:pre-wrap;line-height:1.6">${escapeHtml(message.trim())}</p><p style="color:#4A6A8C">— Mountaineer Mallu · ${escapeHtml(event.title)}</p></div>`
                    );
                    if (ok === false) throw new Error('send failed');
                });
                emailed++;
            }
        }

        res.json({ message: `Sent to ${event.participants.length} participant${event.participants.length === 1 ? '' : 's'}.`, recipients: event.participants.length, emailed });
    } catch (error) {
        next(error);
    }
};
