import mongoose from 'mongoose';

// Background work that must survive a restart (services/jobs.js). Finished jobs are deleted; ones that
// failed for good stay for a month so an admin can see why.
const jobSchema = new mongoose.Schema({
    type: { type: String, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Optional: while a job with this key is waiting or running, adding it again does nothing
    key: { type: String },
    status: { type: String, enum: ['queued', 'running', 'failed'], default: 'queued' },
    priority: { type: Number, default: 0 },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 3 },
    runAt: { type: Date, default: Date.now },
    lockedUntil: { type: Date },
    lastError: { type: String },
    failedAt: { type: Date },
}, { timestamps: true });

jobSchema.index({ status: 1, priority: -1, runAt: 1 });
jobSchema.index({ key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
jobSchema.index({ failedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

const Job = mongoose.model('Job', jobSchema);
export default Job;
