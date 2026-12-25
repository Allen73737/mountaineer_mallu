import ContactMessage from '../models/ContactMessage.js';

// POST /api/contact
export const submitContact = async (req, res, next) => {
    try {
        const { name, email, subject, message } = req.body;

        if (!name || !email || !subject || !message) {
            return res.status(400).json({ error: 'All fields are required.' });
        }
        const limits = { name: 100, email: 254, subject: 200, message: 5000 };
        if (Object.entries({ name, email, subject, message }).some(([k, v]) => typeof v !== 'string' || v.length > limits[k])) {
            return res.status(400).json({ error: 'One of the fields is too long.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            return res.status(400).json({ error: 'Please provide a valid email address.' });
        }

        await ContactMessage.create({ name, email, subject, message });
        res.status(201).json({ message: 'Message received. We will get back to you soon.' });
    } catch (error) {
        next(error);
    }
};
