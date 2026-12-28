import mongoose from 'mongoose';

const storySchema = new mongoose.Schema({
    title: {
        type: String,
        required: [true, 'Story title is required'],
        trim: true,
        maxlength: 200
    },
    excerpt: {
        type: String,
        required: [true, 'Story excerpt is required'],
        maxlength: 500
    },
    content: {
        type: String,
        default: ''
    },
    author: {
        type: String,
        required: [true, 'Author name is required'],
        trim: true
    },
    date: {
        type: String,
        required: true
    },
    region: {
        type: String,
        required: true,
        trim: true
    },
    image: {
        type: String,
        required: [true, 'Story image is required']
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    status: {
        type: String,
        enum: ['pending', 'approved', 'rejected'],
        default: 'pending'
    },
    // Optional GPS track from an uploaded GPX file, simplified client-side to ≤ 600 points
    route: {
        points: {
            type: [[Number]], // [lat, lon, elevation]
            default: undefined,
            validate: [v => !v || v.length <= 800, 'Route has too many points.']
        },
        distanceKm: Number,
        gainM: Number,
        maxElevationM: Number,
        name: { type: String, maxlength: 120 }
    }
}, {
    timestamps: true
});

storySchema.index({ status: 1, createdAt: -1 });
storySchema.index({ createdBy: 1, createdAt: -1 });
storySchema.index({ createdAt: -1 });
storySchema.index({ title: 'text', excerpt: 'text', region: 'text', author: 'text' }, { weights: { title: 10, region: 4, author: 3, excerpt: 2 }, name: 'story_text_search' });

const Story = mongoose.model('Story', storySchema);
export default Story;
