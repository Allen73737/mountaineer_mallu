import Group from '../models/Group.js';
import Post from '../models/Post.js';
import User from '../models/User.js';
import { paginate } from '../utils/paginate.js';
import { uploadToCloudinary, uploadUrlToCloudinary } from '../services/cloudinary.js';
import { notify, emitToGroup } from '../services/notify.js';

const REACTIONS = ['summit', 'heart', 'fire', 'clap', 'strong'];
const isModOrAdmin = (group, user) =>
    group.moderators.some(m => m.toString() === user._id.toString()) || ['admin', 'superadmin'].includes(user.role);

// Only people who are actually in the group can be mentioned
const cleanMentions = (raw, group) => {
    let ids = raw;
    if (typeof raw === 'string') {
        try { ids = JSON.parse(raw); } catch { ids = raw.split(','); }
    }
    if (!Array.isArray(ids)) return [];
    const members = new Set(group.members.map(String));
    return [...new Set(ids.map(String))].filter(id => members.has(id)).slice(0, 20);
};
const snippet = (text = '', n = 120) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// Group cards need how many people are in a group, not who: the database counts them, so a list never
// loads (or shows visitors) every member id
const groupSummaries = async (match = {}) => {
    const size = (list) => ({ $size: { $ifNull: [list, []] } });
    const groups = await Group.aggregate([
        { $match: match },
        { $sort: { createdAt: -1 } },
        { $limit: 200 },
        { $addFields: { memberCount: size('$members'), pendingCount: size('$pendingRequests') } },
        { $project: { members: 0, pendingRequests: 0 } },
    ]);
    return Group.populate(groups, [
        { path: 'moderators', select: 'name avatar', options: { lean: true } },
        { path: 'createdBy', select: 'name', options: { lean: true } },
    ]);
};

const POST_PEOPLE = [
    { path: 'author', select: 'name avatar' },
    { path: 'comments.author', select: 'name avatar' },
    { path: 'mentions', select: 'name' },
];

// GET /api/community/groups
export const listGroups = async (req, res, next) => {
    try {
        res.json({ groups: await groupSummaries() });
    } catch (error) {
        next(error);
    }
};

// GET /api/community/groups/me
export const getMyGroups = async (req, res, next) => {
    try {
        res.json({ groups: await groupSummaries({ members: req.user._id }) });
    } catch (error) {
        next(error);
    }
};

// GET /api/community/groups/:id
export const getGroup = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id).lean();
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        // Posts are for members; email addresses are only for the people who run the group
        const uid = req.user._id.toString();
        const isStaff = ['admin', 'superadmin'].includes(req.user.role);
        const canModerate = isStaff || (group.moderators || []).some(m => String(m) === uid);
        const canRead = canModerate || (group.members || []).some(m => String(m) === uid);
        const { page, limit, skip } = paginate(req.query, 10, 50);
        const [posts, totalPosts] = canRead ? await Promise.all([
            Post.find({ group: group._id }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
            Post.countDocuments({ group: group._id })
        ]) : [[], 0];

        // The same people turn up as members, moderators, authors, commenters and mentions: look everyone up once
        const LISTS = ['members', 'moderators', 'pendingRequests'];
        const ids = new Set([
            group.createdBy,
            ...LISTS.flatMap(list => group[list] || []),
            ...posts.flatMap(p => [p.author, ...(p.mentions || []), ...(p.comments || []).map(c => c.author)]),
        ].filter(Boolean).map(String));
        const users = await User.find({ _id: { $in: [...ids] } }).select(canModerate ? 'name avatar email' : 'name avatar').lean();
        const byId = new Map(users.map(u => [String(u._id), u]));
        const person = (id, fields = ['name', 'avatar']) => {
            const u = byId.get(String(id));
            return u ? Object.fromEntries(['_id', ...fields].filter(k => k in u).map(k => [k, u[k]])) : null;
        };

        const groupJson = {
            ...group,
            ...Object.fromEntries(LISTS.map(list => [list, (group[list] || []).map(id => byId.get(String(id))).filter(Boolean)])),
            createdBy: person(group.createdBy, ['name']),
        };
        if (!canRead) return res.json({ group: groupJson, posts: [], pagination: { page: 1, limit: 0, total: 0, pages: 0 } });

        res.json({
            group: groupJson,
            posts: posts.map(p => ({
                ...p,
                author: person(p.author),
                mentions: (p.mentions || []).map(id => person(id, ['name'])).filter(Boolean),
                comments: (p.comments || []).map(c => ({ ...c, author: person(c.author) })),
                reactions: p.reactions || [],
            })),
            pagination: { page, limit, total: totalPosts, pages: Math.ceil(totalPosts / limit) }
        });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups — admin only
export const createGroup = async (req, res, next) => {
    try {
        const { name, description } = req.body;
        const group = await Group.create({
            name,
            description,
            moderators: [req.user._id],
            members: [req.user._id],
            createdBy: req.user._id
        });

        res.status(201).json({ message: 'Group created.', group });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups/:id/join — request to join
export const requestJoin = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        if (group.members.includes(req.user._id)) {
            return res.status(400).json({ error: 'Already a member.' });
        }
        if (group.pendingRequests.includes(req.user._id)) {
            return res.status(400).json({ error: 'Join request already pending.' });
        }

        await Group.updateOne({ _id: group._id }, { $addToSet: { pendingRequests: req.user._id } });

        notify(group.moderators, {
            type: 'join_request', actor: req.user._id,
            title: `${req.user.name} asked to join ${group.name}`,
            body: 'Review the request in the group settings.',
            link: '/community'
        });

        res.json({ message: 'Join request submitted.' });
    } catch (error) {
        next(error);
    }
};

// PUT /api/community/groups/:id/approve/:userId — moderator
export const approveJoin = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        // Check if requester is moderator or admin
        const isMod = group.moderators.some(m => m.toString() === req.user._id.toString());
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isMod && !isAdmin) {
            return res.status(403).json({ error: 'Only moderators can approve requests.' });
        }

        const userId = req.params.userId;
        // Moves this one person across in a single step, so approvals and new requests can't overwrite each other
        const { modifiedCount } = await Group.updateOne(
            { _id: group._id, pendingRequests: userId },
            { $pull: { pendingRequests: userId }, $addToSet: { members: userId } }
        );
        if (!modifiedCount) {
            return res.status(404).json({ error: 'No pending request from this user.' });
        }

        notify(userId, {
            type: 'join_approved', actor: req.user._id,
            title: `You're in — welcome to ${group.name}`,
            body: 'Say hello to the rope team.',
            link: '/portal/communities'
        });

        res.json({ message: 'User approved.' });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/community/groups/:id/members/:userId — remove member
export const removeMember = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        const isMod = group.moderators.some(m => m.toString() === req.user._id.toString());
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isMod && !isAdmin) {
            return res.status(403).json({ error: 'Only moderators can remove members.' });
        }

        const { userId } = req.params;
        await Group.updateOne({ _id: group._id }, { $pull: { members: userId, moderators: userId } });

        res.json({ message: 'Member removed.' });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups/:id/posts — create post
export const createPost = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        if (!group.members.includes(req.user._id)) {
            return res.status(403).json({ error: 'You must be a member to post.' });
        }

        let imageUrl = '';
        if (req.file) {
            const result = await uploadToCloudinary(req.file.buffer, {
                folder: 'mountaineer-mallu/community',
                transformation: [{ width: 1200, crop: 'limit' }, { quality: 'auto', fetch_format: 'auto' }]
            });
            imageUrl = result.secure_url;
        } else if (req.body.unsplashUrl) {
            const result = await uploadUrlToCloudinary(req.body.unsplashUrl, {
                folder: 'mountaineer-mallu/community',
                transformation: [{ width: 1200, crop: 'limit' }, { quality: 'auto', fetch_format: 'auto' }]
            });
            imageUrl = result.secure_url;
        }

        const mentions = cleanMentions(req.body.mentions, group);
        const post = await Post.create({
            content: req.body.content,
            image: imageUrl,
            group: group._id,
            author: req.user._id,
            mentions
        });

        await post.populate(POST_PEOPLE);
        emitToGroup(group._id, 'community:post', { groupId: String(group._id), post });
        notify(mentions, {
            type: 'mention', actor: req.user._id,
            title: `${req.user.name} mentioned you in ${group.name}`,
            body: snippet(post.content),
            link: '/portal/communities'
        });
        res.status(201).json({ message: 'Post created.', post });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups/:id/posts/:postId/comments — comment
export const addComment = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        if (!group.members.includes(req.user._id)) {
            return res.status(403).json({ error: 'You must be a member to comment.' });
        }

        // Only a post of this group: membership was checked for this group and no other
        const post = await Post.findOne({ _id: req.params.postId, group: group._id });
        if (!post) return res.status(404).json({ error: 'Post not found.' });

        const mentions = cleanMentions(req.body.mentions, group);
        post.comments.push({
            author: req.user._id,
            content: req.body.content,
            mentions
        });
        await post.save();
        await post.populate(POST_PEOPLE);

        emitToGroup(group._id, 'community:post-updated', { groupId: String(group._id), post });
        notify(post.author?._id, {
            type: 'comment', actor: req.user._id,
            title: `${req.user.name} replied to your post`,
            body: snippet(req.body.content),
            link: '/portal/communities'
        });
        notify(mentions.filter(id => id !== String(post.author?._id)), {
            type: 'mention', actor: req.user._id,
            title: `${req.user.name} mentioned you in a reply`,
            body: snippet(req.body.content),
            link: '/portal/communities'
        });

        res.json({ message: 'Comment added.', post });
    } catch (error) {
        next(error);
    }
};

// PUT /api/community/groups/:id/pin — pin message
export const pinMessage = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        const isMod = group.moderators.some(m => m.toString() === req.user._id.toString());
        const isAdmin = ['admin', 'superadmin'].includes(req.user.role);
        if (!isMod && !isAdmin) {
            return res.status(403).json({ error: 'Only moderators can pin messages.' });
        }

        group.pinnedMessage = req.body.message || '';
        await group.save();

        res.json({ message: 'Pinned message updated.', group });
    } catch (error) {
        next(error);
    }
};

// PUT /api/community/groups/:id/moderators/:userId — assign moderator
export const assignModerator = async (req, res, next) => {
    try {
        let group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        const userId = req.params.userId;
        if (!group.members.includes(userId)) {
            return res.status(400).json({ error: 'User must be a member to become moderator.' });
        }

        if (!group.moderators.includes(userId)) {
            group = await Group.findByIdAndUpdate(group._id, { $addToSet: { moderators: userId } }, { new: true });
        }

        res.json({ message: 'Moderator assigned.', group });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/community/groups/:id — delete group
export const deleteGroup = async (req, res, next) => {
    try {
        const group = await Group.findByIdAndDelete(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });

        // Also delete all posts in the group
        await Post.deleteMany({ group: req.params.id });

        res.json({ message: 'Group deleted.' });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups/:id/posts/:postId/react — toggle one reaction per person
export const reactToPost = async (req, res, next) => {
    try {
        const { emoji } = req.body;
        if (!REACTIONS.includes(emoji)) return res.status(400).json({ error: 'Unknown reaction.' });

        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });
        if (!group.members.some(m => m.toString() === req.user._id.toString())) {
            return res.status(403).json({ error: 'You must be a member to react.' });
        }

        // Each step touches only this person's reaction, so many people reacting at once all count
        const user = req.user._id;
        const where = { _id: req.params.postId, group: group._id };
        const react = (filter, change) => Post.findOneAndUpdate({ ...where, ...filter }, change, { new: true });
        let post = await react({ reactions: { $elemMatch: { user, emoji } } }, { $pull: { reactions: { user } } })
            || await react({ 'reactions.user': user }, { $set: { 'reactions.$.emoji': emoji } });
        let added = false;
        if (!post) {
            post = await react({ 'reactions.user': { $ne: user } }, { $push: { reactions: { user, emoji } } });
            added = !!post;
        }
        if (!post) return res.status(404).json({ error: 'Post not found.' });

        emitToGroup(group._id, 'community:reactions', { groupId: String(group._id), postId: String(post._id), reactions: post.reactions });
        if (added) {
            notify(post.author, {
                type: 'reaction', actor: req.user._id,
                title: `${req.user.name} reacted to your post`,
                body: snippet(post.content),
                link: '/portal/communities'
            });
        }
        res.json({ reactions: post.reactions });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/community/groups/:id/posts/:postId — author, moderator or admin
export const deletePost = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });
        const post = await Post.findOne({ _id: req.params.postId, group: group._id });
        if (!post) return res.status(404).json({ error: 'Post not found.' });

        if (post.author.toString() !== req.user._id.toString() && !isModOrAdmin(group, req.user)) {
            return res.status(403).json({ error: 'You can only delete your own posts.' });
        }
        await post.deleteOne();
        emitToGroup(group._id, 'community:post-deleted', { groupId: String(group._id), postId: String(post._id) });
        res.json({ message: 'Post deleted.' });
    } catch (error) {
        next(error);
    }
};

// DELETE /api/community/groups/:id/posts/:postId/comments/:commentId
export const deleteComment = async (req, res, next) => {
    try {
        const group = await Group.findById(req.params.id);
        if (!group) return res.status(404).json({ error: 'Group not found.' });
        const post = await Post.findOne({ _id: req.params.postId, group: group._id });
        if (!post) return res.status(404).json({ error: 'Post not found.' });
        const comment = post.comments.id(req.params.commentId);
        if (!comment) return res.status(404).json({ error: 'Comment not found.' });

        if (comment.author.toString() !== req.user._id.toString() && !isModOrAdmin(group, req.user)) {
            return res.status(403).json({ error: 'You can only delete your own comments.' });
        }
        comment.deleteOne();
        await post.save();
        await post.populate(POST_PEOPLE);
        emitToGroup(group._id, 'community:post-updated', { groupId: String(group._id), post });
        res.json({ message: 'Comment deleted.', post });
    } catch (error) {
        next(error);
    }
};

// POST /api/community/groups/:id/leave
export const leaveGroup = async (req, res, next) => {
    try {
        const me = req.user._id;
        const group = await Group.findByIdAndUpdate(req.params.id, { $pull: { members: me, moderators: me, pendingRequests: me } });
        if (!group) return res.status(404).json({ error: 'Group not found.' });
        res.json({ message: 'You left the group.' });
    } catch (error) {
        next(error);
    }
};
