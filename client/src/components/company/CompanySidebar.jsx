import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
    LayoutDashboard, Briefcase, Users, CalendarCheck, UserPlus, Settings, LogOut, FileSpreadsheet, Building2, Menu, ChevronDown
} from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';

const MAIN_NAV = [
    {
        path: '/company', exact: true, icon: LayoutDashboard, label: 'Dashboard',
        color: { bg: 'bg-blue-50', text: 'text-blue-600', active: 'bg-blue-600' }
    },
    {
        path: '/company/jobs', icon: Briefcase, label: 'Jobs',
        color: { bg: 'bg-violet-50', text: 'text-violet-600', active: 'bg-violet-600' }
    },
    {
        path: '/company/applicants', icon: Users, label: 'Applicants',
        color: { bg: 'bg-emerald-50', text: 'text-emerald-600', active: 'bg-emerald-600' }
    },
    {
        path: '/company/volume-hiring', icon: FileSpreadsheet, label: 'Volume Hiring', module: 'volume_hiring',
        color: { bg: 'bg-indigo-50', text: 'text-indigo-600', active: 'bg-indigo-600' }
    },
    {
        path: '/company/follow-ups', icon: CalendarCheck, label: 'Follow-ups',
        color: { bg: 'bg-amber-50', text: 'text-amber-600', active: 'bg-amber-600' }
    }
];

const MANAGE_NAV = [
    {
        path: '/company/staff', icon: UserPlus, label: 'Staff',
        color: { bg: 'bg-pink-50', text: 'text-pink-600', active: 'bg-pink-600' }
    },
    {
        path: '/company/settings', icon: Settings, label: 'Settings',
        color: { bg: 'bg-slate-100', text: 'text-slate-500', active: 'bg-slate-600' }
    }
];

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
                        <Icon size={14} strokeWidth={2.2} />
                    </div>
                    <span className="truncate">{label}</span>
                </>
            )}
        </NavLink>
    );
}

function SectionLabel({ children }) {
    return (
        <p className="staff-nav-section text-[9px] font-black text-slate-400 uppercase tracking-[0.12em] px-3 pb-1.5">
            {children}
        </p>
    );
}

export function CompanyLayout({ children }) {
    return (
        <div className="flex min-h-[calc(100vh-64px)]">
            <CompanySidebar />
            <main className="staff-main flex-1 min-w-0 ml-[240px] bg-[#f8fafb] p-6">
                {children}
            </main>
        </div>
    );
}

export default function CompanySidebar() {
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const navigate = useNavigate();
    const [menuOpen, setMenuOpen] = useState(false);
    const { hasPermission } = usePermissions();

    const initials = (user.name || user.email || 'C')
        .split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase();

    const handleLogout = () => {
        localStorage.removeItem('user');
        localStorage.removeItem('token');
        window.dispatchEvent(new Event('auth-change'));
        navigate('/jobs');
    };

    const filteredMainNav = MAIN_NAV.filter(item => {
        if (!item.module) return true;
        return hasPermission(item.module, 'view');
    });

    const filteredManageNav = MANAGE_NAV.filter(item => {
        if (!item.module) return true;
        return hasPermission(item.module, 'view');
    });

    const roleLabels = {
        spoc: 'Client SPOC',
        company_hr: 'Company HR',
        company_admin: 'Company Admin',
    };

    return (
        <aside className={`staff-sidebar fixed left-0 top-16 bottom-0 z-40 w-[240px] bg-white border-r border-slate-100 flex flex-col${menuOpen ? ' is-open' : ''}`}>
            {/* ── Company Workspace header ── */}
            <div className="staff-workspace-label">
                <span className="staff-workspace-icon">
                    <Building2 size={18} />
                </span>
                <div className="min-w-0">
                    <strong className="truncate">{user.companyName || 'Company workspace'}</strong>
                    <small>Client portal, connected.</small>
                </div>
            </div>

            {/* ── Mobile toggle ── */}
            <button
                type="button"
                className="staff-menu-toggle"
                aria-expanded={menuOpen}
                aria-controls="company-navigation"
                onClick={() => setMenuOpen(open => !open)}
            >
                <Menu size={18} />
                <span>Workspace navigation</span>
                <ChevronDown size={16} />
            </button>

            {/* ── Navigation ── */}
            <nav
                id="company-navigation"
                aria-label="Company navigation"
                onClick={event => { if (event.target.closest("a")) setMenuOpen(false); }}
                className="flex-1 overflow-y-auto py-4 px-2.5 space-y-0.5 custom-scrollbar"
            >
                <SectionLabel>Main</SectionLabel>
                <div className="space-y-px">
                    {filteredMainNav.map(item => <SidebarLink key={item.path} {...item} />)}
                </div>

                <div className="pt-4">
                    <SectionLabel>Manage</SectionLabel>
                </div>
                <div className="space-y-px">
                    {filteredManageNav.map(item => <SidebarLink key={item.path} {...item} />)}
                </div>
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
                                {user.name || user.email || 'User'}
                            </p>
                            <p className="text-[0.68rem] text-indigo-600 font-medium capitalize truncate leading-tight mt-0.5">
                                {roleLabels[user.role] || user.role?.replace(/_/g, ' ')}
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

                    {user.companyName && (
                        <div className="pt-1.5 border-t border-slate-100 flex items-center gap-1.5 text-[0.68rem] text-slate-500 truncate">
                            <Building2 size={10} className="text-slate-400 shrink-0" />
                            <span className="truncate font-medium text-slate-600" title={user.companyName}>
                                {user.companyName}
                            </span>
                        </div>
                    )}
                </div>
            </div>
        </aside>
    );
}
