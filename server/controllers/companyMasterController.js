const prisma = require('../utils/prismaClient');

/**
 * GET /api/companies-master
 * Returns all canonical companies from the master directory.
 */
async function getCompaniesMaster(req, res) {
    try {
        const companies = await prisma.$queryRaw`
            SELECT id, name, aliases, industry, website
            FROM public."CompanyMaster"
            ORDER BY name ASC
        `;
        return res.json({ success: true, companies });
    } catch (err) {
        console.error('getCompaniesMaster error:', err);
        return res.status(500).json({ error: 'Failed to fetch companies' });
    }
}

/**
 * GET /api/companies-master/:id
 */
async function getCompanyMasterById(req, res) {
    try {
        const rows = await prisma.$queryRaw`
            SELECT id, name, aliases, industry, website
            FROM public."CompanyMaster"
            WHERE id = ${req.params.id}::uuid
            LIMIT 1
        `;
        const company = rows[0] || null;
        if (!company) return res.status(404).json({ error: 'Company not found' });
        return res.json({ success: true, company });
    } catch (err) {
        console.error('getCompanyMasterById error:', err);
        return res.status(500).json({ error: 'Failed to fetch company' });
    }
}

module.exports = {
    getCompaniesMaster,
    getCompanyMasterById,
};
