import GalleryItem from '../models/GalleryItem.js';
import { notifyMany } from '../services/notify.js';
import { paginate } from '../utils/paginate.js';
import { uploadToCloudinary, uploadUrlToCloudinary } from '../services/cloudinary.js';

// GET /api/gallery — approved media only
export const listApproved = async (req, res, next) => {
    try {
        const { page, limit, skip } = paginate(req.query, 20, 60);

        const [items, total] = await Promise.all([
            GalleryItem.find({ status: 'approved' }).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('uploadedBy', 'name').lean(),
            GalleryItem.countDocuments({ status: 'approved' })
        ]);

        res.json({
            items,
            pagination: { page, limit, total, pages: Math.ceil(total / limit) }
        });
    } catch (error) {
        next(error);
    }
};

// GET /api/gallery/pending — admin
export const listPending = async (req, res, next) => {
    try {
        const items = await GalleryItem.find({ status: 'pending' })
            .sort({ createdAt: -1 })
            .limit(200)
            .populate('uploadedBy', 'name email avatar')
            .lean();
        res.json({ items });
    } catch (error) {
        next(error);
    }
};

// GET /api/gallery/all — admin (all items for management)
export const listAll = async (req, res, next) => {
    try {
        const { page, limit, skip } = paginate(req.query, 20, 100);
        const status = req.query.status;

        const filter = status ? { status } : {};

        const [items, total] = await Promise.all([
            GalleryItem.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('uploadedBy', 'name email').lean(),
            GalleryItem.countDocuments(filter)
        ]);

        res.json({
            items,
            pagination: { page, limit, total, pages: Math.ceil(total / limit) }
        });
    } catch (error) {
        next(error);
    }
};

// POST /api/gallery — upload media (user)
export const uploadMedia = async (req, res, next) => {
    try {
        if (!req.file && !req.body.unsplashUrl) {
            return res.status(400).json({ error: 'No media file or Unsplash URL provided.' });
        }

        const { title, type, span } = req.body;
        const mediaType = type || (req.file ? (req.file.mimetype.startsWith('video') ? 'video' : 'image') : 'image');

        const uploadOptions = {
            folder: 'mountaineer-mallu/gallery',
            resource_type: mediaType === 'video' ? 'video' : 'image',
            transformation: []
        };

        if (mediaType === 'image') {
            uploadOptions.transformation = [
                { width: 2000, crop: 'limit' },
                { quality: 'auto', fetch_format: 'auto' }
            ];
        } else if (mediaType === 'video') {
            uploadOptions.transformation = [
                { width: 1280, crop: 'limit' },
                { quality: 'auto', fetch_format: 'auto' }
            ];
        }

        let result;
        if (req.file) {
            result = await uploadToCloudinary(req.file.buffer, uploadOptions);
        } else if (req.body.unsplashUrl) {
            result = await uploadUrlToCloudinary(req.body.unsplashUrl, uploadOptions);
        }

        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        
        const item = await GalleryItem.create({
            type: mediaType,
            url: result.secure_url,
            title: title || 'Untitled',
            span: span || 'col-span-1 row-span-1',
            uploadedBy: req.user._id,
            status: isAdmin ? 'approved' : 'pending',
            ...(isAdmin && { approvedBy: req.user._id })
        });

        res.status(201).json({ message: isAdmin ? 'Media uploaded and approved.' : 'Media uploaded. Awaiting approval.', item });
    } catch (error) {
        next(error);
    }
};

// PUT /api/gallery/:id — admin (update title/span)
export const updateMedia = async (req, res, next) => {
    try {
        const { title, span } = req.body;
        const item = await GalleryItem.findByIdAndUpdate(
            req.params.id,
            { title, span },
            { new: true }
        );
        if (!item) return res.status(404).json({ error: 'Media not found.' });
        res.json({ message: 'Media updated.', item });
    } catch (error) {
        next(error);
    }
};

// GET /api/gallery/user/me
export const getMyMedia = async (req, res, next) => {
    try {
        const items = await GalleryItem.find({ uploadedBy: req.user._id }).sort({ createdAt: -1 }).limit(200).lean();
        res.json({ items });
    } catch (error) {
        next(error);
    }
};

// POST /api/gallery/:id/like
export const toggleLike = async (req, res, next) => {
    try {
        const _id = req.params.id;
        const me = req.user._id;
        // Each step changes only this person's like, so likes arriving at the same moment all count
        const unliked = await GalleryItem.findOneAndUpdate({ _id, likes: me }, { $pull: { likes: me } }, { new: true }).select('likes').lean();
        const item = unliked || await GalleryItem.findByIdAndUpdate(_id, { $addToSet: { likes: me } }, { new: true }).select('likes').lean();
        if (!item) return res.status(404).json({ error: 'Media not found.' });
        res.json({ message: unliked ? 'Unliked' : 'Liked', likesCount: item.likes.length, likes: item.likes });
    } catch (error) {
        next(error);
    }
};

// PUT /api/gallery/:id/approve — admin
export const approveMedia = async (req, res, next) => {
    try {
        const item = await GalleryItem.findByIdAndUpdate(
            req.params.id,
            { status: 'approved', approvedBy: req.user._id },
            { new: true }
        );
        if (!item) return res.status(404).json({ error: 'Media not found.' });
        announceMedia([item], 'approved', req.user._id);
        res.json({ message: 'Media approved.', item });
    } catch (error) {
        next(error);
    }
};

// PUT /api/gallery/:id/reject — admin
export const rejectMedia = async (req, res, next) => {
    try {
        const item = await GalleryItem.findByIdAndUpdate(
            req.params.id,
            { status: 'rejected' },
            { new: true }
        );
        if (!item) return res.status(404).json({ error: 'Media not found.' });
        announceMedia([item], 'rejected', req.user._id);
        res.json({ message: 'Media rejected.', item });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/gallery/:id — admin
export const deleteMedia = async (req, res, next) => {
    try {
        const item = await GalleryItem.findByIdAndDelete(req.params.id);
        if (!item) return res.status(404).json({ error: 'Media not found.' });
        res.json({ message: 'Media deleted.' });
    } catch (error) {
        next(error);
    }
};

const announceMedia = (items, status, actor) => {
    notifyMany(items.map(item => ({
        recipients: item.uploadedBy,
        type: 'media_status', actor,
        title: status === 'approved' ? `Your ${item.type || 'photo'} is in the gallery` : `Your ${item.type || 'photo'} wasn't added to the gallery`,
        body: item.title || '',
        link: status === 'approved' ? '/gallery' : '/portal/submissions'
    })));
};

// PATCH /api/gallery/bulk-status — { ids: [], status: 'approved' | 'rejected' }
export const bulkMediaStatus = async (req, res, next) => {
    try {
        const { ids, status } = req.body;
        if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
        if (!Array.isArray(ids) || !ids.length || ids.length > 100) return res.status(400).json({ error: 'Provide 1–100 ids.' });
        const items = await GalleryItem.find({ _id: { $in: ids } }).select('title type uploadedBy').lean();
        await GalleryItem.updateMany({ _id: { $in: ids } }, status === 'approved' ? { status, approvedBy: req.user._id } : { status });
        announceMedia(items, status, req.user._id);
        res.json({ message: `${items.length} item${items.length === 1 ? '' : 's'} ${status}.`, updated: items.length });
    } catch (error) {
        next(error);
    }
};
