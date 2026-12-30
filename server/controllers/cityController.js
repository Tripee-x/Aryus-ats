const prisma = require('../utils/prismaClient');

/**
 * GET /api/cities
 * Returns all active canonical cities with ID, name, state, and country.
 */
async function getCities(req, res) {
    try {
        const cities = await prisma.$queryRaw`
            SELECT id, name, state, country
            FROM public."City"
            ORDER BY name ASC
        `;
        return res.json({ success: true, cities });
    } catch (err) {
        console.error('getCities error:', err);
        return res.status(500).json({ error: 'Failed to fetch cities' });
    }
}

/**
 * GET /api/cities/:id
 */
async function getCityById(req, res) {
    try {
        const rows = await prisma.$queryRaw`
            SELECT id, name, state, country, aliases
            FROM public."City"
            WHERE id = ${req.params.id}
            LIMIT 1
        `;
        const city = rows[0] || null;
        if (!city) return res.status(404).json({ error: 'City not found' });
        return res.json({ success: true, city });
    } catch (err) {
        console.error('getCityById error:', err);
        return res.status(500).json({ error: 'Failed to fetch city' });
    }
}

module.exports = {
    getCities,
    getCityById,
};
