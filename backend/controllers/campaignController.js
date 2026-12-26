import Campaign from '../models/Campaign.js';
import User from '../models/User.js';
import Event from '../models/Event.js';
import { generateCampaignContent } from '../services/aiInsightsService.js';
import mongoose from 'mongoose';
import { addJob } from '../services/jobs.js';

// POST /api/admin/campaigns/generate — AI-generate a campaign from a prompt
export const generateCampaign = async (req, res, next) => {
    try {
        const { prompt } = req.body;
        if (!prompt || prompt.trim().length < 5) {
            return res.status(400).json({ error: 'Please provide a meaningful campaign prompt.' });
        }

        // Gather platform context for the AI
        const [totalUsers, events] = await Promise.all([
            User.countDocuments(),
            Event.find().sort({ createdAt: -1 }).limit(5).lean()
        ]);

        const platformContext = {
            totalUsers,
            recentEventNames: events.map(e => e.title)
        };

        const generated = await generateCampaignContent(prompt, platformContext);
        if (!generated) {
            return res.status(500).json({ error: 'AI failed to generate campaign content. Please try again.' });
        }

        // Save as draft
        const campaign = await Campaign.create({
            prompt,
            subject: generated.subject,
            preheader: generated.preheader || '',
            headline: generated.headline,
            bodyHtml: generated.bodyHtml,
            ctaText: generated.ctaText,
            ctaUrl: generated.ctaUrl,
            audienceCriteria: generated.audienceCriteria || {},
            estimatedImpact: generated.estimatedImpact || '',
            status: 'draft',
            createdBy: req.user._id
        });

        // Estimate recipient count based on audience filters
        let recipientQuery = {};
        const filters = generated.audienceCriteria?.filters;
        if (filters?.hasExpeditions) {
            recipientQuery['expeditionReminders.0'] = { $exists: true };
        }
        const estimatedRecipients = await User.countDocuments(recipientQuery);

        res.status(201).json({
            message: 'Campaign generated.',
            campaign: { ...campaign.toObject(), estimatedRecipients }
        });
    } catch (error) {
        next(error);
    }
};

// GET /api/admin/campaigns — List all campaigns
export const listCampaigns = async (req, res, next) => {
    try {
        const campaigns = await Campaign.find()
            .sort({ createdAt: -1 })
            .limit(100)
            .populate('createdBy', 'name email')
            .lean();
        res.json({ campaigns });
    } catch (error) {
        next(error);
    }
};

// POST /api/admin/campaigns/:id/approve — Approve and send campaign
export const approveCampaign = async (req, res, next) => {
    try {
        // Checked and claimed in one step: a double click can't email everyone twice
        const campaign = await Campaign.findOneAndUpdate({ _id: req.params.id, status: 'draft' }, { status: 'sending', sendUntil: new mongoose.Types.ObjectId() }, { new: true });
        if (!campaign) {
            const existing = await Campaign.findById(req.params.id).select('status').lean();
            if (!existing) return res.status(404).json({ error: 'Campaign not found.' });
            return res.status(400).json({ error: `Cannot approve a campaign with status "${existing.status}".` });
        }

        // Build recipient list based on audience filters
        let recipientQuery = {};
        const filters = campaign.audienceCriteria?.filters;
        if (filters?.hasExpeditions) {
            recipientQuery['expeditionReminders.0'] = { $exists: true };
        }

        const recipients = await User.countDocuments(recipientQuery);

        // Sending happens in a stored background job: the admin sees "Sending..." at once, and a restart
        // half-way carries on where it stopped. The campaign flips to "sent" when done.
        // Low priority: booking confirmations don't wait behind a long campaign
        await addJob('campaign', { campaignId: campaign._id }, { key: `campaign:${campaign._id}`, priority: -1, maxAttempts: 5 });

        res.json({ message: `Sending campaign to ${recipients} recipients.`, campaign });
    } catch (error) {
        // Revert status on failure
        try {
            await Campaign.findByIdAndUpdate(req.params.id, { status: 'failed' });
        } catch (_) {}
        next(error);
    }
};

// DELETE /api/admin/campaigns/:id — Delete a draft campaign
export const deleteCampaign = async (req, res, next) => {
    try {
        const campaign = await Campaign.findById(req.params.id);
        if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
        if (campaign.status === 'sent') {
            return res.status(400).json({ error: 'Cannot delete a sent campaign.' });
        }
        await campaign.deleteOne();
        res.json({ message: 'Campaign deleted.' });
    } catch (error) {
        next(error);
    }
};
