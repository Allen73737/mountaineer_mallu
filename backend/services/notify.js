import jwt from 'jsonwebtoken';
import Notification from '../models/Notification.js';
import User from '../models/User.js';
import Group from '../models/Group.js';
import logger from '../utils/logger.js';

let ioRef = null;

const readCookie = (header = '', name) => {
    for (const part of header.split(';')) {
        const [k, ...v] = part.trim().split('=');
        if (k === name) return decodeURIComponent(v.join('='));
    }
    return null;
};

/**
 * Wire Socket.IO so each signed-in browser joins a private `user:<id>` room (for notifications)
 * and can follow community groups (`group:<id>`) for live posts. Anonymous sockets still get the
 * public broadcasts (site settings) they always did.
 */
export const attachRealtime = (io) => {
    ioRef = io;

    io.use(async (socket, next) => {
        try {
            const token = readCookie(socket.handshake.headers.cookie, 'jwt');
            if (token) {
                const decoded = jwt.verify(token, process.env.JWT_SECRET);
                const user = await User.findById(decoded.userId).select('_id tokenVersion role');
                if (user && user.tokenVersion === decoded.tokenVersion) {
                    socket.data.userId = user._id.toString();
                    socket.data.isStaff = ['admin', 'superadmin'].includes(user.role);
                }
            }
        } catch {
            // Invalid or expired cookie: stay anonymous
        }
        next();
    });

    io.on('connection', (socket) => {
        if (socket.data.userId) socket.join(`user:${socket.data.userId}`);

        socket.on('group:follow', async (groupId) => {
            const { userId, isStaff } = socket.data;
            if (!userId || !/^[a-f0-9]{24}$/i.test(String(groupId))) return;
            try {
                // Live posts are for members, same as reading the group over the API
                if (isStaff || await Group.exists({ _id: String(groupId), $or: [{ members: userId }, { moderators: userId }] })) {
                    socket.join(`group:${groupId}`);
                }
            } catch (err) {
                logger.warn(`group:follow failed: ${err.message}`);
            }
        });
        socket.on('group:unfollow', (groupId) => socket.leave(`group:${groupId}`));
    });
};

export const emitToGroup = (groupId, event, payload) => {
    ioRef?.to(`group:${groupId}`).emit(event, payload);
};

/**
 * Create notifications for one or more users and push them live.
 * Never throws — a failed notification must not fail the action that caused it.
 */
export const notify = (recipients, message) => notifyMany([{ recipients, ...message }]);

/**
 * Several different notifications at once (bulk approvals, reminders for every trip tomorrow):
 * one insert and one actor lookup for the whole batch, instead of both per message.
 */
export const notifyMany = async (messages) => {
    try {
        const rows = messages.flatMap(({ recipients, type, title, body = '', link = '', actor = null }) => {
            const ids = new Set((Array.isArray(recipients) ? recipients : [recipients]).filter(Boolean).map(String));
            if (actor) ids.delete(String(actor));
            return [...ids].map(recipient => ({ recipient, actor, type, title: title.slice(0, 200), body: body.slice(0, 500), link }));
        });
        if (!rows.length) return;

        const docs = await Notification.insertMany(rows);
        if (ioRef) {
            const actorIds = [...new Set(rows.map(r => r.actor && String(r.actor)).filter(Boolean))];
            const actors = actorIds.length ? await User.find({ _id: { $in: actorIds } }).select('name avatar').lean() : [];
            const byId = new Map(actors.map(a => [String(a._id), a]));
            for (const doc of docs) {
                ioRef.to(`user:${doc.recipient}`).emit('notification', { ...doc.toObject(), actor: byId.get(String(doc.actor)) || null });
            }
        }
    } catch (err) {
        logger.error(`notify failed: ${err.message}`);
    }
};
