import Review from '../models/Review.js';
import { notify } from '../services/notify.js';
import { paginate } from '../utils/paginate.js';

// @desc    Get all approved reviews (Public)
// @route   GET /api/reviews
// @access  Public
export const getApprovedReviews = async (req, res, next) => {
    try {
        // ?page= answers one page plus the figures over all reviews; without it, the newest 100 (home page)
        if (req.query.page) {
            const { page, limit, skip } = paginate(req.query, 24, 50);
            const approved = { status: 'approved' };
            const rating = parseInt(req.query.rating, 10);
            const filter = rating >= 1 && rating <= 5 ? { ...approved, rating } : approved;
            const [reviews, matching, [all]] = await Promise.all([
                Review.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit)
                    .select('content rating author createdAt').populate('author', 'name avatar role').lean(),
                Review.countDocuments(filter),
                Review.aggregate([{ $match: approved }, { $group: { _id: null, average: { $avg: '$rating' }, total: { $sum: 1 } } }]),
            ]);
            return res.json({
                reviews, average: all?.average ?? null, total: all?.total ?? 0,
                pagination: { page, limit, total: matching, pages: Math.ceil(matching / limit) },
            });
        }
        const reviews = await Review.find({ status: 'approved' })
            .populate('author', 'name avatar role')
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        res.json(reviews);
    } catch (error) {
        next(error);
    }
};

// @desc    Submit a review
// @route   POST /api/reviews
// @access  Private (Registered Users)
export const submitReview = async (req, res, next) => {
    try {
        const { content, rating } = req.body;
        
        // Ensure user hasn't submitted a review recently or check if we want to allow multiple.
        // For now, let them submit, but it goes to pending.
        
        const review = await Review.create({
            author: req.user._id,
            content,
            rating,
            status: 'pending' // Default from schema, but explicitly stating
        });
        
        res.status(201).json({ message: 'Review submitted successfully and is pending approval', review });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all reviews (Admin)
// @route   GET /api/reviews/admin
// @access  Private (Admin/SuperAdmin)
export const getAllReviewsAdmin = async (req, res, next) => {
    try {
        const { page, limit, skip } = paginate(req.query, 50, 100);
        const [reviews, total] = await Promise.all([
            Review.find().populate('author', 'name email avatar role').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Review.countDocuments(),
        ]);
        res.json({ reviews, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
    } catch (error) {
        next(error);
    }
};

// @desc    Update review status
// @route   PATCH /api/reviews/:id/status
// @access  Private (Admin/SuperAdmin)
export const updateReviewStatus = async (req, res, next) => {
    try {
        const { status } = req.body;
        if (!['pending', 'approved', 'rejected'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status' });
        }

        const review = await Review.findByIdAndUpdate(
            req.params.id,
            { status },
            { new: true, runValidators: true }
        ).populate('author', 'name email avatar');

        if (!review) {
            return res.status(404).json({ error: 'Review not found' });
        }
        if (status === 'approved' && review.author?._id) {
            notify(review.author._id, { type: 'review_status', actor: req.user._id, title: 'Your review is live — thank you!', body: '', link: '/reviews' });
        }
        res.json(review);
    } catch (error) {
        next(error);
    }
};

// @desc    Update review content and rating
// @route   PUT /api/reviews/:id
// @access  Private (Admin/SuperAdmin)
export const updateReview = async (req, res, next) => {
    try {
        const { content, rating, status } = req.body;

        const review = await Review.findByIdAndUpdate(
            req.params.id,
            { content, rating, status },
            { new: true, runValidators: true }
        ).populate('author', 'name email avatar');

        if (!review) {
            return res.status(404).json({ error: 'Review not found' });
        }
        res.json(review);
    } catch (error) {
        next(error);
    }
};

// @desc    Delete a review
// @route   DELETE /api/reviews/:id
// @access  Private (Admin/SuperAdmin)
export const deleteReview = async (req, res, next) => {
    try {
        const review = await Review.findById(req.params.id);
        if (!review) {
            return res.status(404).json({ error: 'Review not found' });
        }
        await review.deleteOne();
        res.json({ message: 'Review deleted successfully' });
    } catch (error) {
        next(error);
    }
};

// PATCH /api/reviews/bulk-status — { ids: [], status }
export const bulkReviewStatus = async (req, res, next) => {
    try {
        const { ids, status } = req.body;
        if (!['pending', 'approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
        if (!Array.isArray(ids) || !ids.length || ids.length > 100) return res.status(400).json({ error: 'Provide 1–100 ids.' });
        const reviews = await Review.find({ _id: { $in: ids } }).select('author status');
        await Review.updateMany({ _id: { $in: ids } }, { status });
        if (status === 'approved') {
            notify(reviews.filter(r => r.status !== 'approved').map(r => r.author), { type: 'review_status', actor: req.user._id, title: 'Your review is live — thank you!', body: '', link: '/reviews' });
        }
        res.json({ message: `${reviews.length} review${reviews.length === 1 ? '' : 's'} updated.`, updated: reviews.length });
    } catch (error) {
        next(error);
    }
};
