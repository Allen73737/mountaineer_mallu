import { fetchWithTimeout } from '../utils/http.js';

// Unsplash allows 50 searches an hour on a free key, and people repeat the same words: keep answers for an hour
const answers = new Map();
const ANSWER_TTL_MS = 60 * 60 * 1000;

export const searchUnsplashImages = async (query, perPage = 6) => {
    const key = `${perPage}|${String(query).trim().toLowerCase()}`;
    const known = answers.get(key);
    if (known && Date.now() - known.at < ANSWER_TTL_MS) return known.images;

    if (!process.env.UNSPLASH_ACCESS_KEY) {
        throw new Error('Unsplash API key not configured.');
    }

    try {
        const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${perPage}&orientation=landscape`;
        
        const response = await fetchWithTimeout(url, {
            headers: {
                Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}`,
                'Accept-Version': 'v1'
            }
        });

        if (!response.ok) {
            const error = await response.text();
            throw new Error(`Unsplash API error: ${response.status} - ${error}`);
        }

        const data = await response.json();
        
        const images = data.results.map(img => ({
            id: img.id,
            url: img.urls.regular, // Standard high-res
            thumb: img.urls.thumb, // For the dropdown preview
            authorName: img.user.name,
            authorLink: img.user.links.html,
            altText: img.alt_description || 'Unsplash image'
        }));
        if (answers.size >= 300) answers.delete(answers.keys().next().value);
        answers.set(key, { at: Date.now(), images });
        return images;
    } catch (error) {
        console.error('[Unsplash Service] Search failed:', error.message);
        throw error;
    }
};
