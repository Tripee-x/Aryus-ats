
const { uploadBufferAsRaw } = require('../utils/uploadToCloudinary');
const prisma = require('../utils/prismaClient');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');
const { signFileUrl } = require('../utils/signedFileUrl');

const safeParseJSON = (str, fallback = {}) => {
    if (!str) return fallback;
    try { return JSON.parse(str); } catch { return fallback; }
};

const workOrderForClient = (workOrder) => ({
    ...workOrder,
    rateCard: safeParseJSON(workOrder.rateCard),
    agreementUrl: signFileUrl(workOrder.agreementUrl),
});

// POST /api/work-orders
const createWorkOrder = async (req, res) => {
    try {
        const { applicationId, companyId, jobId, candidateId, rateCard, notes } = req.body;
        if (!applicationId || !companyId || !jobId || !candidateId) {
            return res.status(400).json({ error: 'applicationId, companyId, jobId, and candidateId are required' });
        }

        const existing = await prisma.workOrder.findUnique({ where: { applicationId } });
        if (existing) return res.status(400).json({ error: 'A work order already exists for this application' });

        const workOrder = await prisma.workOrder.create({
            data: {
                applicationId,
                companyId,
                jobId,
                candidateId,
                rateCard: JSON.stringify(rateCard || {}),
                notes: notes || null,
                createdById: req.user.userId,
            },
            include: {
                company: { select: { id: true, name: true } },
                application: {
                    include: {
                        candidate: { select: { id: true, name: true, email: true } },
                        job: { select: { id: true, title: true } }
                    }
                }
            }
        });

        res.status(201).json(workOrderForClient(workOrder));
    } catch (err) {
        console.error('[WorkOrder] createWorkOrder error:', err);
        res.status(500).json({ error: err.message });
    }
};

// GET /api/work-orders
const listWorkOrders = async (req, res) => {
    try {
        const { status, companyId } = req.query;
        const where = {};
        if (status) where.status = status;

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null) {
            where.companyId = companyId && allocatedIds.includes(companyId) ? companyId : { in: allocatedIds };
        } else if (companyId) {
            where.companyId = companyId;
        }

        const workOrders = await prisma.workOrder.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                company: { select: { id: true, name: true } },
                application: {
                    include: {
                        candidate: { select: { id: true, name: true, email: true } },
                        job: { select: { id: true, title: true } }
                    }
                }
            }
        });

        res.json(workOrders.map(workOrderForClient));
    } catch (err) {
        console.error('[WorkOrder] listWorkOrders error:', err);
        res.status(500).json({ error: err.message });
    }
};

// GET /api/work-orders/:id
const getWorkOrder = async (req, res) => {
    try {
        const workOrder = await prisma.workOrder.findUnique({
            where: { id: req.params.id },
            include: {
                company: { select: { id: true, name: true } },
                application: {
                    include: {
                        candidate: { select: { id: true, name: true, email: true, phone: true } },
                        job: { select: { id: true, title: true, department: true } }
                    }
                }
            }
        });
        if (!workOrder) return res.status(404).json({ error: 'Work order not found' });

        const allocatedIds = await getAllocatedCompanyIds(req.user);
        if (allocatedIds !== null && workOrder.companyId && !allocatedIds.includes(workOrder.companyId)) {
            return res.status(403).json({ error: 'Access denied: You do not have permission to view this work order' });
        }

        res.json(workOrderForClient(workOrder));
    } catch (err) {
        console.error('[WorkOrder] getWorkOrder error:', err);
        res.status(500).json({ error: err.message });
    }
};

// PUT /api/work-orders/:id
const updateWorkOrder = async (req, res) => {
    try {
        const { rateCard, notes, status } = req.body;
        const data = {};
        if (rateCard !== undefined) data.rateCard = JSON.stringify(rateCard);
        if (notes !== undefined) data.notes = notes;
        if (status !== undefined) {
            if (!['draft', 'sent', 'signed', 'active'].includes(status)) {
                return res.status(400).json({ error: 'Invalid status' });
            }
            data.status = status;
        }

        const workOrder = await prisma.workOrder.update({
            where: { id: req.params.id },
            data,
        });
        res.json(workOrderForClient(workOrder));
    } catch (err) {
        if (err.code === 'P2025') return res.status(404).json({ error: 'Work order not found' });
        res.status(500).json({ error: err.message });
    }
};

// POST /api/work-orders/:id/agreement  (file upload)
const uploadAgreement = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'Agreement file is required' });

        const result = await uploadBufferAsRaw({
            buffer: req.file.buffer,
            folder: 'work-order-agreements',
            originalName: req.file.originalname,
            publicIdPrefix: 'agreement',
            uniqueKey: `${req.params.id}_${Date.now()}`,
        });

        const workOrder = await prisma.workOrder.update({
            where: { id: req.params.id },
            data: { agreementUrl: result.secure_url },
        });
        res.json(workOrderForClient(workOrder));
    } catch (err) {
        if (err.code === 'P2025') return res.status(404).json({ error: 'Work order not found' });
        res.status(500).json({ error: err.message });
    }
};

// PATCH /api/work-orders/:id/sign
const signWorkOrder = async (req, res) => {
    try {
        const workOrder = await prisma.workOrder.update({
            where: { id: req.params.id },
            data: { status: 'signed', signedAt: new Date() },
        });
        res.json(workOrderForClient(workOrder));
    } catch (err) {
        if (err.code === 'P2025') return res.status(404).json({ error: 'Work order not found' });
        res.status(500).json({ error: err.message });
    }
};

module.exports = {
    createWorkOrder,
    listWorkOrders,
    getWorkOrder,
    updateWorkOrder,
    uploadAgreement,
    signWorkOrder,
};
