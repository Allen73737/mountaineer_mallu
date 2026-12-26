import mongoose from 'mongoose';

// Page speed measured in visitors' browsers (routes/vitals.js). A capped collection: MongoDB drops the
// oldest readings by itself, so this can never grow past 8 MB however busy the site gets.
const vitalSchema = new mongoose.Schema({
    name: { type: String, required: true },
    value: { type: Number, required: true },
    page: { type: String, default: '' },
    conn: { type: String, default: '' },
    mobile: { type: Boolean, default: false },
    at: { type: Date, default: Date.now },
}, { versionKey: false, capped: { size: 8 * 1024 * 1024, max: 40000 } });

const Vital = mongoose.model('Vital', vitalSchema);
export default Vital;
