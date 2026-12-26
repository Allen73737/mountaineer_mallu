import mongoose from 'mongoose';

// One document per scheduled job per day. The unique _id lets exactly one server claim the run.
const jobRunSchema = new mongoose.Schema({
    _id: { type: String },
    createdAt: { type: Date, default: Date.now, expires: 7 * 24 * 60 * 60 }
});

const JobRun = mongoose.model('JobRun', jobRunSchema);
export default JobRun;
