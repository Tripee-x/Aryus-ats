const prisma = require('../utils/prismaClient');
const { rolesOf } = require('../middleware/roleGuard');
const { hasNoteRole } = require('../utils/noteAccess');
const { COMPANY_PORTAL } = require('../utils/jobAccess');
const { getAllocatedCompanyIds } = require('../utils/staffCompanyHelper');

const STAFF_ROLES = ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager'];
const EMPTY_COUNTS = () => ({ totalUnread: 0, candidateUnreadMap: {}, recentNotifications: [] });

/**
 * The job filter for the notes this user may see in the bell, or false when
 * they may see none. Same rule as utils/jobAccess.assertJobAccess, applied as
 * a query instead of per job: the bell carries note content and candidate
 * emails, so it must not reach further than the notes routes and the
 * chat-notification socket event.
 *   - no note role (candidate, company_onboarder, ...): nothing
 *   - allocated staff: their companies' jobs plus internal (companyId null)
 *     jobs; null from getAllocatedCompanyIds means unrestricted
 *   - company portal user: their company only, and within it their group;
 *     nothing without a companyId
 */
async function bellJobFilter(user) {
    if (!hasNoteRole(user)) return false;
    const roles = rolesOf(user);
    const isStaff = roles.some((r) => STAFF_ROLES.includes(r));
    const isCompanyUser = !isStaff && roles.some((r) => COMPANY_PORTAL.includes(r));

    if (isCompanyUser) {
        if (!user.companyId) return false;
        const jobWhere = { companyId: user.companyId };
        if (user.groupId) jobWhere.OR = [{ groupId: null }, { groupId: user.groupId }];
        return jobWhere;
    }

    const allocated = await getAllocatedCompanyIds(user);
    if (allocated === null) return null;
    return { OR: [{ companyId: { in: allocated } }, { companyId: null }] };
}

/**
 * Get unread chat counts for the logged in user:
 * - totalUnread count
 * - candidateUnreadMap: { [applicationId]: count }
 * - recentNotifications: list of recent unread messages
 */
const getUnreadChatCounts = async (req, res) => {
    try {
        const userId = req.user?.userId || req.user?.id;
        if (!userId) {
            return res.status(401).json({ error: 'User unauthorized' });
        }

        const userRole = req.user?.role || '';
        // Candidates must never receive internal candidate discussion/timeline messages
        if (userRole === 'candidate') {
            return res.json(EMPTY_COUNTS());
        }

        const jobFilter = await bellJobFilter(req.user);
        if (jobFilter === false) return res.json(EMPTY_COUNTS());

        // 1. Fetch user's chat read bookmarks
        const chatReads = await prisma.applicationChatRead.findMany({
            where: { userId }
        });
        const readMap = new Map();
        chatReads.forEach(cr => {
            readMap.set(cr.applicationId, cr.lastReadAt);
        });

        // 2. Fetch recent notes across the applications this user may see, excluding notes sent by self
        const notes = await prisma.note.findMany({
            where: {
                ...(jobFilter ? { application: { job: jobFilter } } : {}),
                OR: [
                    { authorId: { not: userId } },
                    { authorId: null }
                ]
            },
            include: {
                application: {
                    select: {
                        id: true,
                        candidate: {
                            select: {
                                id: true,
                                name: true,
                                email: true
                            }
                        },
                        job: {
                            select: {
                                id: true,
                                title: true
                            }
                        }
                    }
                }
            },
            orderBy: { createdAt: 'desc' },
            take: 300
        });

        // 4. Calculate unread counts per application
        const candidateUnreadMap = {};
        let totalUnread = 0;
        const recentNotifications = [];

        for (const note of notes) {
            const lastRead = readMap.get(note.applicationId);
            const isUnread = !lastRead || new Date(note.createdAt) > new Date(lastRead);

            if (isUnread) {
                totalUnread += 1;
                candidateUnreadMap[note.applicationId] = (candidateUnreadMap[note.applicationId] || 0) + 1;

                if (recentNotifications.length < 20) {
                    recentNotifications.push({
                        id: note.id,
                        applicationId: note.applicationId,
                        candidateId: note.application?.candidate?.id,
                        candidateName: note.application?.candidate?.name || 'Candidate',
                        candidateEmail: note.application?.candidate?.email,
                        jobTitle: note.application?.job?.title || 'Job Application',
                        authorName: note.authorName || 'Team Member',
                        authorRole: note.authorRole || 'User',
                        authorType: note.authorType || 'staff',
                        companyName: note.companyName || '',
                        content: note.content,
                        createdAt: note.createdAt
                    });
                }
            }
        }

        return res.json({
            totalUnread,
            candidateUnreadMap,
            recentNotifications
        });
    } catch (err) {
        console.error('[getUnreadChatCounts] Error:', err);
        return res.status(500).json({ error: err.message });
    }
};

/**
 * Mark all chat messages for an application as read by the current user
 */
const markChatAsRead = async (req, res) => {
    try {
        const { applicationId } = req.params;
        const userId = req.user?.userId || req.user?.id;

        if (!applicationId || !userId) {
            return res.status(400).json({ error: 'Application ID and User are required' });
        }

        if (req.user?.role === 'candidate') {
            return res.json({ success: true, applicationId, readAt: new Date() });
        }

        const now = new Date();

        await prisma.applicationChatRead.upsert({
            where: {
                applicationId_userId: { applicationId, userId }
            },
            update: { lastReadAt: now },
            create: { applicationId, userId, lastReadAt: now }
        });

        // Also mark matching in-app notification rows as read
        try {
            await prisma.notification.updateMany({
                where: {
                    userId,
                    metadata: { contains: applicationId },
                    status: 'pending'
                },
                data: { status: 'read' }
            });
        } catch (_) {}

        // Tell this user's own open tabs (their per-user socket room), not
        // every connected socket.
        const io = req.app?.get('io');
        if (io) {
            io.to(`user:${userId}`).emit('chat-read', {
                applicationId,
                userId,
                readAt: now
            });
        }

        return res.json({ success: true, applicationId, readAt: now });
    } catch (err) {
        console.error('[markChatAsRead] Error:', err);
        return res.status(500).json({ error: err.message });
    }
};

/**
 * Mark all candidate chat messages as read for the logged in user
 */
const markAllChatsAsRead = async (req, res) => {
    try {
        const userId = req.user?.userId || req.user?.id;
        if (!userId) {
            return res.status(401).json({ error: 'User unauthorized' });
        }

        if (req.user?.role === 'candidate') {
            return res.json({ success: true, count: 0, readAt: new Date() });
        }

        const now = new Date();

        // 1. Find all distinct application IDs with notes not authored by this user
        const distinctApps = await prisma.note.findMany({
            where: {
                OR: [
                    { authorId: { not: userId } },
                    { authorId: null }
                ]
            },
            select: { applicationId: true },
            distinct: ['applicationId']
        });

        // 2. Upsert ApplicationChatRead for each application
        const upsertPromises = distinctApps
            .filter(item => Boolean(item.applicationId))
            .map(item =>
                prisma.applicationChatRead.upsert({
                    where: {
                        applicationId_userId: {
                            applicationId: item.applicationId,
                            userId
                        }
                    },
                    update: { lastReadAt: now },
                    create: {
                        applicationId: item.applicationId,
                        userId,
                        lastReadAt: now
                    }
                })
            );

        await Promise.all(upsertPromises);

        // 3. Mark in-app notification records as read
        try {
            await prisma.notification.updateMany({
                where: {
                    userId,
                    status: 'pending'
                },
                data: { status: 'read' }
            });
        } catch (_) {}

        // 4. Tell this user's own open tabs (per-user socket room)
        const io = req.app?.get('io');
        if (io) {
            io.to(`user:${userId}`).emit('chat-all-read', {
                userId,
                readAt: now
            });
        }

        return res.json({ success: true, count: distinctApps.length, readAt: now });
    } catch (err) {
        console.error('[markAllChatsAsRead] Error:', err);
        return res.status(500).json({ error: err.message });
    }
};

module.exports = {
    getUnreadChatCounts,
    markChatAsRead,
    markAllChatsAsRead
};
