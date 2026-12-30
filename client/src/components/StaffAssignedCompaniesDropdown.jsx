import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import apiClient from '../api/apiClient';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faBuilding, faChevronDown, faSearch, faExternalLink, faArrowRight
} from '@fortawesome/free-solid-svg-icons';

function CompanyLogo({ company }) {
    const [imgError, setImgError] = useState(false);

    if (company.logoUrl && !imgError) {
        return (
            <div className="w-8 h-8 rounded-lg bg-white border border-slate-200/90 flex items-center justify-center p-1 shrink-0 overflow-hidden shadow-2xs group-hover:border-indigo-300 transition-colors">
                <img
                    src={company.logoUrl}
                    alt={company.name}
                    onError={() => setImgError(true)}
                    className="w-full h-full object-contain"
                />
            </div>
        );
    }

    const initial = (company.name || '').trim().charAt(0).toUpperCase();

    return (
        <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-xs shrink-0 group-hover:bg-indigo-600 group-hover:text-white transition-colors">
            {initial || <FontAwesomeIcon icon={faBuilding} />}
        </div>
    );
}

export default function StaffAssignedCompaniesDropdown({ user }) {
    const [open, setOpen] = useState(false);
    const [companies, setCompanies] = useState([]);
    const [loading, setLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [search, setSearch] = useState('');
    const dropdownRef = useRef(null);
    const navigate = useNavigate();
    const location = useLocation();

    const userRoles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
    const isCandidate = userRoles.includes('candidate') || user?.role === 'candidate';
    const isCompanyUser = ['spoc', 'company_hr', 'company_admin'].some(r => userRoles.includes(r));
    const isStaff = userRoles.some(r => ['super_admin', 'hr_admin', 'recruitment_manager', 'recruiter', 'bdm', 'hiring_manager', 'company_onboarder', 'employee'].includes(r));
    const isCandidateRoute = location.pathname.startsWith('/candidate');

    const shouldShow = isStaff && !isCandidate && !isCompanyUser && !isCandidateRoute;

    useEffect(() => {
        if (!shouldShow) return;
        apiClient.get('/companies')
            .then(res => {
                if (Array.isArray(res.data)) {
                    setCompanies(res.data);
                    setLoadFailed(false);
                }
            })
            .catch(() => setLoadFailed(true))
            .finally(() => setLoading(false));
    }, [user?.id, user?.role, shouldShow]);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const filtered = companies.filter(c =>
        (c.name || '').toLowerCase().includes(search.toLowerCase()) ||
        (c.industry || '').toLowerCase().includes(search.toLowerCase())
    );

    if (!shouldShow) return null;

    return (
        <div className="relative inline-block text-left" ref={dropdownRef}>
            {/* Trigger Button */}
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(prev => !prev)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer shadow-xs select-none ${
                    open
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-700 ring-2 ring-indigo-200'
                        : 'bg-white border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50 text-slate-700'
                }`}
                title="Assigned Companies"
            >
                <div className="w-5 h-5 rounded-md bg-indigo-100/80 flex items-center justify-center text-indigo-600 shrink-0">
                    <FontAwesomeIcon icon={faBuilding} className="text-[0.68rem]" />
                </div>
                <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-800">Assigned Companies</span>
                    <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white font-black text-[0.65rem]">
                        {companies.length}
                    </span>
                </div>
                <FontAwesomeIcon
                    icon={faChevronDown}
                    className={`text-[0.65rem] text-slate-400 transition-transform duration-200 ${open ? 'rotate-180 text-indigo-600' : ''}`}
                />
            </button>

            {/* Dropdown Menu */}
            {open && (
                <div className="absolute right-0 mt-2 w-80 bg-white rounded-2xl shadow-xl border border-slate-100 z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                    {/* Header */}
                    <div className="p-3.5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between border-b border-slate-800">
                        <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-lg bg-indigo-500/30 border border-indigo-400/30 flex items-center justify-center text-indigo-300 text-xs">
                                <FontAwesomeIcon icon={faBuilding} />
                            </div>
                            <div>
                                <h4 className="text-xs font-bold text-white tracking-wide">
                                    Assigned Companies ({companies.length})
                                </h4>
                                <p className="text-[0.65rem] text-indigo-200/70">Companies allocated to your account</p>
                            </div>
                        </div>
                    </div>

                    {/* Search if more than 3 companies */}
                    {companies.length > 3 && (
                        <div className="p-2.5 border-b border-slate-100 bg-slate-50">
                            <div className="relative">
                                <FontAwesomeIcon icon={faSearch} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={e => setSearch(e.target.value)}
                                    aria-label="Search assigned companies"
                                    placeholder="Search assigned companies..."
                                    className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 placeholder:text-slate-400"
                                />
                            </div>
                        </div>
                    )}

                    {/* Companies List */}
                    <div className="max-h-72 overflow-y-auto p-2 space-y-1.5 custom-scrollbar">
                        {loading ? (
                            <div className="py-6 text-center text-xs text-slate-400">Loading companies...</div>
                        ) : filtered.length === 0 ? (
                            <div className="py-6 text-center">
                                <p className="text-xs font-semibold text-slate-600">{loadFailed ? 'Companies could not be loaded' : 'No companies found'}</p>
                                <p className="text-[0.7rem] text-slate-400 mt-0.5">
                                    {loadFailed ? 'Reload the page to try again.' : search ? 'No assigned companies match your search.' : 'No companies are assigned to you yet.'}
                                </p>
                            </div>
                        ) : (
                            filtered.map(comp => (
                                <button
                                    type="button"
                                    key={comp.id}
                                    onClick={() => {
                                        setOpen(false);
                                        navigate(`/admin/companies/${comp.id}`);
                                    }}
                                    className="w-full text-left p-2.5 rounded-xl border border-slate-100 bg-white hover:bg-indigo-50/60 hover:border-indigo-200 transition-all cursor-pointer group flex items-center justify-between gap-3 shadow-xs"
                                >
                                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                        <CompanyLogo company={comp} />
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5">
                                                <h5 className="text-xs font-bold text-slate-800 group-hover:text-indigo-700 truncate leading-tight">
                                                    {comp.name}
                                                </h5>
                                                {comp.status === 'active' ? (
                                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" title="Active" />
                                                ) : null}
                                            </div>
                                            <div className="flex items-center gap-2 mt-0.5">
                                                <span className="text-[0.65rem] text-slate-400 font-medium truncate">
                                                    {comp.industry || 'General'}
                                                </span>
                                                {comp._count?.jobs !== undefined && (
                                                    <span className="text-[0.62rem] text-slate-500 font-medium flex items-center gap-1">
                                                        · {comp._count.jobs} Job{comp._count.jobs !== 1 ? 's' : ''}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="text-slate-300 group-hover:text-indigo-600 transition-colors shrink-0 pr-1">
                                        <FontAwesomeIcon icon={faArrowRight} className="text-xs" />
                                    </div>
                                </button>
                            ))
                        )}
                    </div>

                    {/* Footer */}
                    <div className="p-2.5 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[0.7rem]">
                        <span className="text-slate-400 font-medium">Total: {companies.length}</span>
                        <button
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                navigate('/admin/companies');
                            }}
                            className="font-bold text-indigo-600 hover:text-indigo-700 hover:underline cursor-pointer flex items-center gap-1"
                        >
                            <span>Manage Companies</span>
                            <FontAwesomeIcon icon={faExternalLink} className="text-[0.6rem]" />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
