import { useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
    LayoutDashboard, Star, Briefcase, Users,
    Building2, FileText, RefreshCw, Upload, UserPlus,
    Menu, ChevronDown, Settings, LogOut, Cpu, SendToBack, MessagesSquare, ShieldCheck, FileSpreadsheet, Sparkles
} from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import apiClient from '../../api/apiClient';
import OpportunityPoolIcon from '../common/OpportunityPoolIcon';

const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];
const ALL_STAFF_ROLES = ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'employee', 'bdm', 'hiring_manager', 'company_onboarder'];

const ROLE_LABELS = {
    super_admin: 'Super Admin',
    hr_admin: 'HR Admin',
    recruitment_manager: 'Recruitment Manager',
    recruiter: 'Recruiter',
    employee: 'Technical Interviewer',
    bdm: 'Business Development Manager',
    hiring_manager: 'Hiring Manager',
    company_onboarder: 'Company Onboarding Manager',
    spoc: 'Client SPOC',
    company_hr: 'Company HR',
    company_admin: 'Company Admin',
    candidate: 'Candidate'
};

// ── Nav config with moduleKeys ──────────────────────────────────────────────────
const MAIN_NAV = [
    {
        path: '/admin', exact: true, icon: LayoutDashboard, label: 'Dashboard',
        moduleKey: 'dashboard',
        roles: [...ALL_STAFF_ROLES, ...COMPANY_ROLES],
        color: { bg: 'bg-blue-50', text: 'text-blue-600', active: 'bg-blue-600' },
    },
    {
        path: '/admin/my-reviews', icon: Star, label: 'My Reviews',
        moduleKey: 'my_reviews',
        // recruiter and the company roles come for the Review Queue tab (they have no assigned reviews).
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'employee', 'hiring_manager', 'recruiter', ...COMPANY_ROLES],
        color: { bg: 'bg-amber-50', text: 'text-amber-500', active: 'bg-amber-500' },
    },
    {
        path: '/admin/jobs', icon: Briefcase, label: 'Jobs',
        moduleKey: 'jobs',
        roles: [...ALL_STAFF_ROLES, ...COMPANY_ROLES],
        color: { bg: 'bg-violet-50', text: 'text-violet-600', active: 'bg-violet-600' },
    },
    {
        path: '/admin/applicants', icon: Users, label: 'Applicants',
        moduleKey: 'applicants',
        roles: [...ALL_STAFF_ROLES, ...COMPANY_ROLES],
        color: { bg: 'bg-emerald-50', text: 'text-emerald-600', active: 'bg-emerald-600' },
    },
    {
        path: '/admin/client-pool', icon: Cpu, label: 'Client pool',
        moduleKey: 'client_pool',
        roles: ALL_STAFF_ROLES,
        color: { bg: 'bg-blue-50', text: 'text-blue-600', active: 'bg-blue-600' },
    },
    {
        path: '/admin/opportunity-pool', icon: OpportunityPoolIcon, label: 'Opportunity Pool',
        moduleKey: 'opportunity_pool',
        roles: ALL_STAFF_ROLES,
        color: { bg: 'bg-blue-50', text: 'text-blue-600', active: 'bg-blue-600' },
    },
];

const MANAGE_NAV = [
    {
        path: '/admin/companies', icon: Building2, label: 'Companies',
        moduleKey: 'companies',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager'],
        color: { bg: 'bg-rose-50', text: 'text-rose-500', active: 'bg-rose-500' },
    },
    {
        path: '/admin/work-orders', icon: FileText, label: 'Work Orders',
        moduleKey: 'work_orders',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm'],
        color: { bg: 'bg-orange-50', text: 'text-orange-500', active: 'bg-orange-500' },
    },
    {
        path: '/admin/volume-hiring', icon: FileSpreadsheet, label: 'Volume Hiring',
        moduleKey: 'volume_hiring',
        roles: [...ALL_STAFF_ROLES, ...COMPANY_ROLES],
        color: { bg: 'bg-indigo-50', text: 'text-indigo-600', active: 'bg-indigo-600' },
    },
    {
        path: '/admin/interviews', icon: MessagesSquare, label: 'Interviews',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter'],
        color: { bg: 'bg-cyan-50', text: 'text-cyan-600', active: 'bg-cyan-600' },
    },
    {
        path: '/admin/client-tracker', icon: SendToBack, label: 'Client Tracker',
        moduleKey: 'client_tracker',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm'],
        color: { bg: 'bg-violet-50', text: 'text-violet-600', active: 'bg-violet-600' },
    },
    {
        path: '/admin/follow-ups', icon: RefreshCw, label: 'Follow-ups',
        moduleKey: 'follow_ups',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager', 'recruiter', 'bdm'],
        color: { bg: 'bg-teal-50', text: 'text-teal-600', active: 'bg-teal-600' },
    },
    {
        path: '/admin/upload', icon: Upload, label: 'Upload Resumes',
        moduleKey: 'bulk_upload',
        roles: ['hr_admin', 'super_admin', 'recruiter', 'recruitment_manager'],
        color: { bg: 'bg-sky-50', text: 'text-sky-600', active: 'bg-sky-600' },
    },
    {
        path: '/admin/staff', icon: UserPlus, label: 'Staff',
        moduleKey: 'staff_management',
        roles: ['hr_admin', 'super_admin', 'recruitment_manager'],
        color: { bg: 'bg-pink-50', text: 'text-pink-600', active: 'bg-pink-600' },
    },
    {
        path: '/admin/roles', icon: ShieldCheck, label: 'Roles & Permissions',
        moduleKey: 'roles_permissions',
        roles: ['hr_admin', 'super_admin'],
        color: { bg: 'bg-indigo-50', text: 'text-indigo-600', active: 'bg-indigo-600' },
    },
    {
        path: '/admin/company-staff', icon: UserPlus, label: 'Staff',
        moduleKey: 'staff_management',
        roles: COMPANY_ROLES,
        color: { bg: 'bg-pink-50', text: 'text-pink-600', active: 'bg-pink-600' },
    },
    {
        path: '/admin/ai-usage', icon: Cpu, label: 'AI Usage',
        moduleKey: 'ai_usage',
        roles: ['hr_admin', 'super_admin'],
        color: { bg: 'bg-indigo-50', text: 'text-indigo-600', active: 'bg-indigo-600' },
    },
    {
        path: '/admin/settings', icon: Settings, label: 'Settings',
        roles: ALL_STAFF_ROLES,
        color: { bg: 'bg-slate-100', text: 'text-slate-500', active: 'bg-slate-600' },
    },
    {
        path: '/company/settings', icon: Settings, label: 'Settings',
        roles: COMPANY_ROLES,
        color: { bg: 'bg-slate-100', text: 'text-slate-500', active: 'bg-slate-600' },
    },
];

// ── Single nav item ────────────────────────────────────────────────────────────
function SidebarLink({ path, icon: Icon, label, exact, color }) {
    return (
        <NavLink
            to={path}
            end={exact}
            className={({ isActive }) =>
                `staff-nav-link flex items-center gap-3 px-3 py-[7px] rounded-xl text-[0.8rem] font-medium transition-all duration-150 ${
                    isActive
                        ? 'bg-white shadow-[0_1px_4px_rgba(15,23,42,0.09)] text-slate-900 font-semibold'
                        : 'text-slate-500 hover:bg-white/70 hover:text-slate-800'
                }`
            }
        >
            {({ isActive }) => (
                <>
                    <div className={`w-7 h-7 rounded-[8px] flex items-center justify-center shrink-0 transition-colors ${
                        isActive ? `${color.active} text-white shadow-sm` : `${color.bg} ${color.text}`
                    }`}>
                        <Icon size={13} strokeWidth={2.2} />
                    </div>
                    <span className="truncate">{label}</span>
                </>
            )}
        </NavLink>
    );
}

// ── Section heading ────────────────────────────────────────────────────────────
function SectionLabel({ children }) {
    return (
        <p className="staff-nav-section text-[9px] font-black text-slate-400 uppercase tracking-[0.12em] px-3 pb-1.5">
            {children}
        </p>
    );
}

// ── Main export ────────────────────────────────────────────────────────────────
export default function AdminSidebar() {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const navigate = useNavigate();
    const [menuOpen, setMenuOpen] = useState(false);
    const { hasPermission, isModuleHidden, isAdmin, permissions, refreshPermissions } = usePermissions();

    const [allocatedCompanies, setAllocatedCompanies] = useState(() => {
        if (Array.isArray(user.allocatedCompanies) && user.allocatedCompanies.length > 0) {
            return user.allocatedCompanies;
        }
        if (user.companyName) {
            const names = user.companyName.split(',').map(n => n.trim()).filter(Boolean);
            return names.map((name, i) => ({ id: user.companyIds?.[i] || `comp-${i}`, name }));
        }
        return [];
    });

    useEffect(() => {
        const isCompanyUser = COMPANY_ROLES.includes(user.role);
        if (!isAdmin && !['super_admin', 'candidate'].includes(user.role) && !isCompanyUser) {
            if (!permissions || Object.keys(permissions).length === 0) {
                refreshPermissions();
            }
        }
    }, [isAdmin, user.role, permissions, refreshPermissions]);

    // Fetch allocated companies for staff users
    useEffect(() => {
        const isStaffUser = ALL_STAFF_ROLES.includes(user.role);
        if (isStaffUser && user.role !== 'super_admin') {
            apiClient.get('/companies')
                .then(res => {
                    if (Array.isArray(res.data)) {
                        setAllocatedCompanies(res.data);
                    }
                })
                .catch(() => {});
        }
    }, [user.role]);

    const isUserAllowed = (item) => {
        if (isModuleHidden(item.moduleKey)) return false;

        const isCompanyUser = COMPANY_ROLES.includes(user.role);

        // Company Portal users (SPOC, Company HR, Company Admin)
        if (isCompanyUser) {
            return Boolean(item.roles && item.roles.some(r => COMPANY_ROLES.includes(r)));
        }

        // If the nav item is exclusively for Company Portal roles, hide from internal staff
        if (item.roles && item.roles.every(r => COMPANY_ROLES.includes(r))) {
            return false;
        }

        // Super admin always allowed for internal modules
        if (isAdmin || user.role === 'super_admin') {
            return true;
        }

        // Check if role has dynamic module permission configured in Roles & Permissions
        if (item.moduleKey && permissions && permissions[item.moduleKey]) {
            return hasPermission(item.moduleKey, 'view');
        }

        // Fallback to role list if specified
        if (item.roles) {
            return item.roles.includes(user.role);
        }

        return true;
    };

    const visibleMain   = MAIN_NAV.filter(isUserAllowed);
    const visibleManage = MANAGE_NAV.filter(isUserAllowed);

    const initials = (user.name || user.email || 'S')
        .split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase();

    const handleLogout = () => {
        localStorage.removeItem('user');
        localStorage.removeItem('token');
        window.dispatchEvent(new Event('auth-change'));
        navigate('/login');
    };



    return (
        <aside className={`staff-sidebar fixed left-0 top-16 bottom-0 z-40 w-[220px] bg-slate-50/90 border-r border-slate-100 flex flex-col${menuOpen ? ' is-open' : ''}`}>
            <div className="staff-workspace-label"><span className="staff-workspace-icon"><Briefcase size={18} /></span><div><strong>Staff workspace</strong><small>Recruitment, connected.</small></div></div>
            <button type="button" className="staff-menu-toggle" aria-expanded={menuOpen} aria-controls="staff-navigation" onClick={() => setMenuOpen(open => !open)}><Menu size={18} /><span>Workspace navigation</span><ChevronDown size={16} /></button>

            {/* ── Navigation ── */}
            <nav id="staff-navigation" aria-label="Staff navigation" onClick={event => { if (event.target.closest("a")) setMenuOpen(false); }} className="flex-1 overflow-y-auto py-4 px-2.5 space-y-0.5 custom-scrollbar">
                {visibleMain.length > 0 && (
                    <>
                        <SectionLabel>Main</SectionLabel>
                        <div className="space-y-px">
                            {visibleMain.map(item => <SidebarLink key={item.path} {...item} />)}
                        </div>
                    </>
                )}

                {visibleManage.length > 0 && (
                    <>
                        <div className="pt-4">
                            <SectionLabel>Manage</SectionLabel>
                        </div>
                        <div className="space-y-px">
                            {visibleManage.map(item => <SidebarLink key={item.path} {...item} />)}
                        </div>
                    </>
                )}
            </nav>

            {/* ── User footer ── */}
            <div className="staff-sidebar-profile p-3 border-t border-slate-100 shrink-0">
                <div className="bg-white rounded-xl p-2.5 shadow-[0_1px_3px_rgba(15,23,42,0.06)] border border-slate-100 space-y-2">
                    <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white text-xs font-bold shrink-0 select-none shadow-sm">
                            {initials}
                        </div>
                        <div className="flex-1 min-w-0">
                            <p className="text-[0.78rem] font-semibold text-slate-800 truncate leading-tight">
                                {user.name || user.email || 'Staff'}
                            </p>
                            <p className="text-[0.68rem] text-indigo-600 font-medium capitalize truncate leading-tight mt-0.5">
                                {ROLE_LABELS[user.role] || user.role?.replace(/_/g, ' ')}
                            </p>
                        </div>
                        <button
                            onClick={handleLogout}
                            title="Log out"
                            className="shrink-0 w-7 h-7 flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                        >
                            <LogOut size={13} strokeWidth={2.2} />
                        </button>
                    </div>

                    {/* Compact company chip in profile */}
                    {allocatedCompanies.length > 0 && (
                        <div className="pt-1.5 border-t border-slate-100 flex items-center gap-1.5 text-[0.68rem] text-slate-500 truncate">
                            <Building2 size={10} className="text-slate-400 shrink-0" />
                            <span className="truncate font-medium text-slate-600" title={allocatedCompanies.map(c => c.name).join(', ')}>
                                {allocatedCompanies.map(c => c.name).join(', ')}
                            </span>
                        </div>
                    )}
                </div>
            </div>
        </aside>
    );
}
