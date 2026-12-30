require('dotenv').config();
const prisma = require('../utils/prismaClient');

const ALL_MODULES = [
    { key: 'dashboard', name: 'Dashboard Overview' },
    { key: 'jobs', name: 'Jobs & Requisitions' },
    { key: 'applicants', name: 'Applicants Pipeline' },
    { key: 'candidate_detail', name: 'Candidate Details & Screening' },
    { key: 'my_reviews', name: 'My Reviews & Evaluations' },
    { key: 'interviews', name: 'Interview Management' },
    { key: 'bulk_upload', name: 'Bulk Resume Upload' },
    { key: 'client_pool', name: 'Client pool', description: 'Talent candidate directory, resume viewing, profiles, and candidate search' },
    { key: 'opportunity_pool', name: 'Opportunity Pool', description: 'Market job postings, external requisitions, and employer hiring trends' },
    { key: 'companies', name: 'Client Companies' },
    { key: 'company_creation', name: 'Add & Onboard New Companies' },
    { key: 'work_orders', name: 'Work Orders & SOW' },
    { key: 'volume_hiring', name: 'Volume Hiring' },
    { key: 'client_tracker', name: 'Client Submissions Tracker' },
    { key: 'follow_ups', name: 'Follow-ups & Reminders' },
    { key: 'staff_management', name: 'Staff & User Management' },
    { key: 'roles_permissions', name: 'Roles & Permissions', description: 'System-wide role-based access control matrix and permission configuration' },
    { key: 'ai_usage', name: 'AI Usage & Analytics', description: 'AI token utilization, costs, and analysis logs' },
    { key: 'settings', name: 'System & Company Settings', description: 'Platform preferences, email notifications, and integrations' },
];

const DEFAULT_ROLES = [
    {
        key: 'super_admin',
        name: 'Super Admin',
        description: 'Full system access to all modules and configurations',
        isSystem: true,
        defaultAccess: 'edit',
    },
    {
        key: 'hr_admin',
        name: 'HR Admin',
        description: 'Full administrative control over recruitment, staff, and settings',
        isSystem: true,
        defaultAccess: 'edit',
    },
    {
        key: 'recruitment_manager',
        name: 'Recruitment Manager',
        description: 'Manages jobs, team applicants, interviews, and client tracking',
        isSystem: true,
        overrides: {
            staff_management: 'view',
            ai_usage: 'none',
        },
        defaultAccess: 'edit',
    },
    {
        key: 'recruiter',
        name: 'Recruiter',
        description: 'Schedules interviews, uploads resumes, and manages candidate pipeline',
        isSystem: true,
        overrides: {
            companies: 'view',
            work_orders: 'view',
            staff_management: 'none',
            ai_usage: 'none',
            settings: 'edit',
        },
        defaultAccess: 'edit',
    },
    {
        key: 'employee',
        name: 'Employee / Technical Interviewer',
        description: 'Reviews candidate interviews and submits evaluations',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'view',
            applicants: 'view',
            candidate_detail: 'view',
            my_reviews: 'edit',
            interviews: 'view',
            bulk_upload: 'none',
            companies: 'none',
            work_orders: 'none',
            client_tracker: 'none',
            follow_ups: 'none',
            staff_management: 'none',
            ai_usage: 'none',
            settings: 'edit',
            client_pool: 'view',
        },
        defaultAccess: 'none',
    },
    {
        key: 'bdm',
        name: 'Business Development Manager (BDM)',
        description: 'Manages client accounts, work orders, submissions, and business leads',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'edit',
            applicants: 'view',
            candidate_detail: 'view',
            my_reviews: 'none',
            interviews: 'view',
            bulk_upload: 'none',
            companies: 'edit',
            work_orders: 'edit',
            volume_hiring: 'edit',
            client_tracker: 'edit',
            follow_ups: 'edit',
            staff_management: 'none',
            ai_usage: 'none',
            settings: 'edit',
            client_pool: 'view',
            opportunity_pool: 'edit',
        },
        defaultAccess: 'none',
    },
    {
        key: 'hiring_manager',
        name: 'Hiring Manager',
        description: 'Reviews applicants for assigned job positions',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'view',
            applicants: 'view',
            candidate_detail: 'view',
            my_reviews: 'edit',
            interviews: 'view',
            volume_hiring: 'view',
            client_pool: 'view',
            opportunity_pool: 'view',
            settings: 'edit',
        },
        defaultAccess: 'none',
    },
    {
        key: 'company_onboarder',
        name: 'Company Onboarding Manager',
        description: 'Creates, onboards, and manages new client corporate companies and accounts',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            companies: 'edit',
            company_creation: 'edit',
            work_orders: 'view',
            volume_hiring: 'view',
            client_tracker: 'view',
            staff_management: 'none',
            ai_usage: 'none',
            settings: 'edit',
            client_pool: 'view',
        },
        defaultAccess: 'none',
    },
    {
        key: 'spoc',
        name: 'Client SPOC',
        description: 'Client single point of contact for candidate submissions',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'view',
            applicants: 'view',
            candidate_detail: 'view',
            volume_hiring: 'view',
            client_tracker: 'view',
        },
        defaultAccess: 'none',
    },
    {
        key: 'company_hr',
        name: 'Company HR',
        description: 'Client company HR personnel',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'edit',
            applicants: 'view',
            candidate_detail: 'view',
            volume_hiring: 'edit',
            staff_management: 'view',
            settings: 'view',
        },
        defaultAccess: 'none',
    },
    {
        key: 'company_admin',
        name: 'Company Admin',
        description: 'Client company portal administrator',
        isSystem: true,
        overrides: {
            dashboard: 'view',
            jobs: 'edit',
            applicants: 'view',
            candidate_detail: 'view',
            volume_hiring: 'edit',
            staff_management: 'edit',
            settings: 'edit',
        },
        defaultAccess: 'none',
    },
];

const accessLevelFor = (roleDef, moduleKey) => roleDef.overrides?.[moduleKey] ?? roleDef.defaultAccess;

async function seedRoles() {
    console.log('🌱 Seeding roles and module permissions...');

    for (const roleDef of DEFAULT_ROLES) {
        const role = await prisma.role.upsert({
            where: { key: roleDef.key },
            update: {
                name: roleDef.name,
                description: roleDef.description,
                isSystem: roleDef.isSystem,
            },
            create: {
                key: roleDef.key,
                name: roleDef.name,
                description: roleDef.description,
                isSystem: roleDef.isSystem,
            },
        });

        for (const mod of ALL_MODULES) {
            const accessLevel = accessLevelFor(roleDef, mod.key);

            await prisma.rolePermission.upsert({
                where: {
                    roleId_moduleKey: {
                        roleId: role.id,
                        moduleKey: mod.key,
                    },
                },
                update: {
                    accessLevel: accessLevel,
                },
                create: {
                    roleId: role.id,
                    moduleKey: mod.key,
                    accessLevel: accessLevel,
                },
            });
        }
        console.log(` ✅ Configured role: ${role.name} (${role.key})`);
    }

    // Also ensure any custom roles have permissions initialized for new modules
    const customRoles = await prisma.role.findMany({
        where: { isSystem: false },
        include: { permissions: true },
    });
    for (const crole of customRoles) {
        for (const mod of ALL_MODULES) {
            const exists = crole.permissions.some(p => p.moduleKey === mod.key);
            if (!exists) {
                await prisma.rolePermission.create({
                    data: {
                        roleId: crole.id,
                        moduleKey: mod.key,
                        accessLevel: 'none',
                    }
                });
            }
        }
    }

    console.log('🎉 Role seeding completed successfully!');
}

if (require.main === module) {
    seedRoles()
        .then(() => process.exit(0))
        .catch((err) => {
            console.error('❌ Error seeding roles:', err);
            process.exit(1);
        });
}

module.exports = { seedRoles, ALL_MODULES, DEFAULT_ROLES, accessLevelFor };
