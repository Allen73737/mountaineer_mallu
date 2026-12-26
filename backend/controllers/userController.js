import User from '../models/User.js';
import { uploadToCloudinary } from '../services/cloudinary.js';
import { validatePasswordStrength } from './authController.js';
import { generateToken, setTokenCookie } from '../middleware/auth.js';
import { paginate } from '../utils/paginate.js';

// PUT /api/users/profile — Complete/update profile
export const updateProfile = async (req, res, next) => {
    try {
        if (req.user.email === 'demo@mountaineermallu.com') {
            return res.status(403).json({ error: 'Action not permitted for demo accounts.' });
        }
        const { place, city, state, zip, phone, whatsapp } = req.body;

        // Saved through the document, not findByIdAndUpdate: address and phone numbers are encrypted at rest,
        // and only save() runs the encryption. A direct update left them readable and lost the change on reload.
        const user = req.user;
        user.address = { place, city, state, zip };
        if (phone !== undefined) user.phone = phone;
        if (whatsapp !== undefined) user.whatsapp = whatsapp;
        user.isProfileComplete = true;
        await user.save();

        res.json({ message: 'Profile updated successfully.', user: user.toProfileJSON() });
    } catch (error) {
        next(error);
    }
};

// PUT /api/users/password — Change password
export const changePassword = async (req, res, next) => {
    try {
        if (req.user.email === 'demo@mountaineermallu.com') {
            return res.status(403).json({ error: 'Action not permitted for demo accounts.' });
        }
        const { currentPassword, newPassword } = req.body;

        if (!currentPassword || !newPassword) {
            return res.status(400).json({ error: 'Current and new passwords are required.' });
        }

        if (!validatePasswordStrength(newPassword)) {
            return res.status(400).json({ error: 'New password must be 8-128 characters with an uppercase letter, a lowercase letter, a number, and a special character.' });
        }

        // Need to explicitly select password
        const user = await User.findById(req.user._id).select('+password');
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        if (!user.password) {
            return res.status(400).json({ error: 'Account has no password (e.g. registered via Google). Please use forgot password or contact support.' });
        }

        const isMatch = await user.comparePassword(currentPassword);
        if (!isMatch) {
            return res.status(400).json({ error: 'Incorrect current password.' });
        }

        user.password = newPassword;
        // Sign out every other device; this one gets a fresh cookie and stays signed in
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        await user.save(); // pre-save hook will hash the new password
        setTokenCookie(res, generateToken(user._id, user.tokenVersion));

        res.json({ message: 'Password changed successfully.' });
    } catch (error) {
        next(error);
    }
};

// PUT /api/users/avatar — Upload avatar
export const uploadAvatar = async (req, res, next) => {
    try {
        if (req.user.email === 'demo@mountaineermallu.com') {
            return res.status(403).json({ error: 'Action not permitted for demo accounts.' });
        }
        if (!req.file) {
            return res.status(400).json({ error: 'No image file provided.' });
        }

        const result = await uploadToCloudinary(req.file.buffer, {
            folder: 'mountaineer-mallu/avatars',
            transformation: [
                { width: 400, height: 400, crop: 'fill', gravity: 'face' },
                { quality: 'auto', fetch_format: 'auto' }
            ]
        });

        const user = await User.findByIdAndUpdate(
            req.user._id,
            { avatar: result.secure_url },
            { new: true }
        );

        res.json({ message: 'Avatar uploaded.', avatar: result.secure_url, user: user.toProfileJSON() });
    } catch (error) {
        next(error);
    }
};

// GET /api/users — List all users (admin)
export const listUsers = async (req, res, next) => {
    try {
        const { page, limit, skip } = paginate(req.query, 20, 50);
        const search = String(req.query.search || '').slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        const filter = search
            ? { $or: [{ name: new RegExp(search, 'i') }, { email: new RegExp(search, 'i') }] }
            : {};

        const [users, total] = await Promise.all([
            User.find(filter).select('-password').sort({ createdAt: -1 }).skip(skip).limit(limit),
            User.countDocuments(filter)
        ]);

        res.json({
            users: users.map(u => u.toProfileJSON()),
            pagination: {
                page,
                limit,
                total,
                pages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/users/:id — Delete user
export const deleteUser = async (req, res, next) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        if (user.email === 'demo@mountaineermallu.com') {
            return res.status(403).json({ error: 'Cannot delete the demo account.' });
        }

        // Prevent deleting superadmin
        if (user.role === 'superadmin') {
            return res.status(403).json({ error: 'Cannot delete a Super Admin account.' });
        }

        await User.findByIdAndDelete(req.params.id);
        res.json({ message: 'User deleted successfully.' });
    } catch (error) {
        next(error);
    }
};

// PUT /api/users/:id/role — Change user role
export const changeRole = async (req, res, next) => {
    try {
        const { role } = req.body;
        if (!['user', 'admin', 'superadmin'].includes(role)) {
            return res.status(400).json({ error: 'Invalid role.' });
        }

        const user = await User.findById(req.params.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        // When promoting to admin, give default permissions
        const updates = { role };
        if (role === 'admin') {
            updates.permissions = {
                manageStories: true,
                manageEvents: true,
                manageGallery: false,
                manageCommunity: false,
                manageUsers: false
            };
        } else if (role === 'superadmin') {
            updates.permissions = {
                manageStories: true,
                manageEvents: true,
                manageGallery: true,
                manageCommunity: true,
                manageUsers: true
            };
        } else {
            updates.permissions = {
                manageStories: false,
                manageEvents: false,
                manageGallery: false,
                manageCommunity: false,
                manageUsers: false
            };
        }

        const updated = await User.findByIdAndUpdate(req.params.id, updates, { new: true });
        res.json({ message: 'Role updated.', user: updated.toProfileJSON() });
    } catch (error) {
        next(error);
    }
};

// GET /api/users/me
export const getMyProfile = async (req, res, next) => {
    try {
        // The session check has just loaded this user; only the linked media is still missing
        const user = await req.user.populate(['collections.items', 'downloads']);
        res.json({ user: user.toProfileJSON() });
    } catch (error) {
        next(error);
    }
};

// POST /api/users/collections
export const createCollection = async (req, res, next) => {
    try {
        const { name } = req.body;
        if (!name) return res.status(400).json({ error: 'Collection name is required.' });

        const user = await User.findByIdAndUpdate(req.user._id, { $push: { collections: { name, items: [] } } }, { new: true }).select('collections').lean();
        res.status(201).json({ message: 'Collection created.', collections: user.collections });
    } catch (error) {
        next(error);
    }
};

// POST /api/users/collections/:collectionId/items
export const addToCollection = async (req, res, next) => {
    try {
        const { itemId } = req.body;
        if (!itemId) return res.status(400).json({ error: 'Item ID is required.' });

        const user = await User.findOneAndUpdate(
            { _id: req.user._id, 'collections._id': req.params.collectionId },
            { $addToSet: { 'collections.$.items': itemId } },
            { new: true }
        ).select('collections').lean();
        if (!user) return res.status(404).json({ error: 'Collection not found.' });
        res.json({ message: 'Added to collection.', collections: user.collections });
    } catch (error) {
        next(error);
    }
};

// POST /api/users/downloads
export const trackDownload = async (req, res, next) => {
    try {
        const { itemId } = req.body;
        if (!itemId) return res.status(400).json({ error: 'Item ID is required.' });

        const user = await User.findByIdAndUpdate(req.user._id, { $addToSet: { downloads: itemId } }, { new: true }).select('downloads').lean();
        res.json({ message: 'Download tracked.', downloads: user.downloads });
    } catch (error) {
        next(error);
    }
};

// GET /api/users/me/expeditions
export const getMyExpeditions = async (req, res, next) => {
    try {
        const user = await req.user.populate('expeditionReminders.eventId');

        // Filter out any where eventId is null (in case event was deleted)
        const expeditions = user.expeditionReminders.filter(er => er.eventId);
        
        res.json({ expeditions });
    } catch (error) {
        next(error);
    }
};

// PATCH /api/users/me/expeditions/:eventId/reminder
export const toggleExpeditionReminder = async (req, res, next) => {
    try {
        const { eventId } = req.params;
        const { enabled } = req.body;
        
        const { matchedCount } = await User.updateOne(
            { _id: req.user._id, 'expeditionReminders.eventId': eventId },
            { $set: { 'expeditionReminders.$.enabled': !!enabled } }
        );
        if (!matchedCount) {
            return res.status(404).json({ error: 'Expedition registration not found.' });
        }

        res.json({ message: 'Reminder updated successfully.', enabled: !!enabled });
    } catch (error) {
        next(error);
    }
};

// GET /api/users/me/wishlist
export const getWishlist = async (req, res, next) => {
    try {
        const user = await req.user.populate('wishlist');
        res.json({ wishlist: user.wishlist });
    } catch (error) {
        next(error);
    }
};

// PATCH /api/users/me/wishlist/:itemId
export const toggleWishlist = async (req, res, next) => {
    try {
        const { itemId } = req.params;
        const _id = req.user._id;
        const removed = await User.findOneAndUpdate({ _id, wishlist: itemId }, { $pull: { wishlist: itemId } }, { new: true }).select('wishlist').lean();
        const user = removed || await User.findByIdAndUpdate(_id, { $addToSet: { wishlist: itemId } }, { new: true }).select('wishlist').lean();
        res.json({ message: removed ? 'Removed from wishlist' : 'Added to wishlist', wishlist: user.wishlist });
    } catch (error) {
        next(error);
    }
};
