import Campaign from '../models/Campaign.js';
import Event from '../models/Event.js';
import GalleryItem from '../models/GalleryItem.js';
import User from '../models/User.js';
import { clearCache } from '../middleware/cache.js';
import { generateGalleryTags } from './aiInsightsService.js';
import { sendEmail, sendEventRegistrationEmail } from './email.js';
import { defineJob } from './jobs.js';
import { notify } from './notify.js';
import logger from '../utils/logger.js';

// Payloads hold ids, not addresses or names: people are looked up when the email goes out, so a deleted
// account gets nothing and no personal data is copied around.

defineJob('registration-email', async ({ userId, eventId }) => {
    const [user, event] = await Promise.all([
        User.findById(userId).select('email name').lean(),
        Event.findById(eventId).select('title date location').lean(),
    ]);
    if (user && event) await sendEventRegistrationEmail(user.email, user.name, event.title, event.date, event.location);
});

const escapeHtml = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

defineJob('event-message', async ({ userId, eventTitle, subject, message }) => {
    const user = await User.findById(userId).select('email name').lean();
    if (!user?.email) return;
    const ok = await sendEmail(
        user.email,
        `${eventTitle} — ${subject}`,
        `Hi ${user.name},\n\n${message}\n\n— Mountaineer Mallu`,
        `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;color:#08284C"><p>Hi ${escapeHtml(user.name)},</p><p style="white-space:pre-wrap;line-height:1.6">${escapeHtml(message)}</p><p style="color:#4A6A8C">— Mountaineer Mallu · ${escapeHtml(eventTitle)}</p></div>`
    );
    if (ok === false) throw new Error('send failed');
});

const campaignEmail = (campaign) => {
    const site = (process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0];
    return `
                    <div style="font-family:'Inter',Arial,sans-serif;max-width:600px;margin:0 auto;background:#0D1A2B;border-radius:16px;overflow:hidden;border:1px solid rgba(100,190,255,0.12);">
                        <div style="height:3px;background:linear-gradient(90deg,transparent,#64BEFF,#E2955A,transparent);"></div>
                        <div style="padding:40px;text-align:center;">
                            <p style="font-size:10px;font-weight:600;color:rgba(240,248,255,0.25);letter-spacing:4px;text-transform:uppercase;margin-bottom:24px;">MOUNTAINEER MALLU</p>
                            <h1 style="font-family:'Playfair Display',Georgia,serif;font-size:32px;font-weight:700;color:#F0F8FF;margin:0 0 16px;line-height:1.2;">${campaign.headline}</h1>
                            <div style="height:1px;background:linear-gradient(90deg,transparent,rgba(100,190,255,0.3),transparent);margin:24px 0;"></div>
                            <div style="font-size:15px;color:rgba(240,248,255,0.7);line-height:1.8;text-align:left;padding:0 20px;">${campaign.bodyHtml}</div>
                            <div style="margin-top:32px;">
                                <a href="${site}${campaign.ctaUrl || '/'}" style="display:inline-block;padding:16px 40px;background:#64BEFF;color:#08101C;font-weight:700;font-size:15px;border-radius:12px;text-decoration:none;letter-spacing:0.5px;">${campaign.ctaText}</a>
                            </div>
                        </div>
                        <div style="padding:20px 40px;text-align:center;border-top:1px solid rgba(100,190,255,0.12);">
                            <p style="font-size:11px;color:rgba(240,248,255,0.25);">© ${new Date().getFullYear()} Mountaineer Mallu · European Alps</p>
                        </div>
                    </div>`;
};

// Emails in flight at once per campaign: fast, but well inside the mail provider's rate limit
const CAMPAIGN_BATCH = 5;

// A campaign remembers the last person it reached (`sendCursor`), so after a restart it carries on from
// there: at most the one batch that was in flight can arrive twice
defineJob('campaign', async ({ campaignId }) => {
    let campaign = await Campaign.findOne({ _id: campaignId, status: 'sending' }).lean();
    if (!campaign) return;
    const audience = campaign.audienceCriteria?.filters?.hasExpeditions ? { 'expeditionReminders.0': { $exists: true } } : {};
    const html = campaignEmail(campaign);
    for (;;) {
        const batch = await User.find({
            ...audience,
            _id: { ...(campaign.sendCursor && { $gt: campaign.sendCursor }), $lte: campaign.sendUntil },
        }).sort({ _id: 1 }).limit(CAMPAIGN_BATCH).select('email').lean();
        if (!batch.length) break;
        const results = await Promise.all(batch.map(r => sendEmail(r.email, campaign.subject, '', html)));
        campaign = await Campaign.findByIdAndUpdate(campaignId, {
            $set: { sendCursor: batch[batch.length - 1]._id },
            $inc: { recipientCount: results.filter(ok => ok !== false).length },
        }, { new: true }).lean();
        if (!campaign) return; // deleted while sending: stop here
    }
    await Campaign.updateOne({ _id: campaignId }, { status: 'sent', sentAt: new Date() });
    logger.info(`[Campaign] ${campaignId} sent to ${campaign.recipientCount} recipients.`);
}, ({ campaignId }) => Campaign.updateOne({ _id: campaignId, status: 'sending' }, { status: 'failed' }));

const TAG_BATCH = 5;

defineJob('gallery-tag-all', async ({ requestedBy }) => {
    const untagged = { $or: [{ aiTags: { $exists: false } }, { aiTags: { $size: 0 } }] };
    let last = null, seen = 0, tagged = 0;
    for (;;) {
        // Walks the ids, so photos the AI has no answer for are passed once instead of coming back forever
        const batch = await GalleryItem.find({ ...untagged, ...(last && { _id: { $lt: last } }) })
            .sort({ _id: -1 }).limit(TAG_BATCH).select('title type createdAt').lean();
        if (!batch.length) break;
        const results = await Promise.all(batch.map(item => generateGalleryTags(item))); // answers [] on failure
        const writes = batch
            .map((item, i) => ({ updateOne: { filter: { _id: item._id }, update: { aiTags: results[i] } } }))
            .filter((_, i) => results[i].length > 0);
        if (writes.length) await GalleryItem.bulkWrite(writes);
        last = batch[batch.length - 1]._id;
        seen += batch.length;
        tagged += writes.length;
    }
    if (tagged) await clearCache('/api/gallery');
    await notify(requestedBy, {
        type: 'system',
        title: `Photo tagging finished: ${tagged} of ${seen} tagged`,
        body: tagged < seen ? 'The AI had no answer for the rest. Run it again later to retry them.' : 'Refresh the gallery to see the new tags.',
        link: '/summit-control-panel/gallery',
    });
});
