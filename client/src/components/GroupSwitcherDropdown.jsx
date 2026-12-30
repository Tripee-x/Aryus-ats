import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBuilding, faChevronDown, faCheck, faSpinner, faExchangeAlt, faSearch } from '@fortawesome/free-solid-svg-icons';
import { API_BASE } from '../api/apiBase';

export default function GroupSwitcherDropdown({ user }) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [accounts, setAccounts] = useState(() => {
        try {
            const cached = localStorage.getItem('userAccounts');
            if (cached) {
                const parsed = JSON.parse(cached);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
        } catch { /* ignore */ }
        if (user?.groupName) {
            return [{
                spocId: user.id,
                groupName: user.groupName,
                groupIdCode: user.groupIdCode || '',
                name: user.name || '',
                email: user.email || ''
            }];
        }
        return [];
    });
    const [loading, setLoading] = useState(false);
    const [switchingId, setSwitchingId] = useState(null);
    const dropdownRef = useRef(null);

    const fetchAccounts = () => {
        const token = localStorage.getItem('token');
        if (!token) return;

        axios.get(`${API_BASE}/auth/my-accounts`, {
            headers: { Authorization: `Bearer ${token}` }
        }).then(res => {
            const accs = res.data?.accounts || [];
            if (accs.length > 0) {
                setAccounts(accs);
                localStorage.setItem('userAccounts', JSON.stringify(accs));
            }
        }).catch(err => {
            console.error('Failed to fetch user accounts:', err);
        });
    };

    useEffect(() => {
        fetchAccounts();
    }, [user?.id, user?.companyId]);

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    const handleSwitch = async (spocId) => {
        if (!spocId || spocId === user?.id) {
            setOpen(false);
            return;
        }
        setLoading(true);
        setSwitchingId(spocId);
        const token = localStorage.getItem('token');

        try {
            const res = await axios.post(
                `${API_BASE}/auth/switch-account`,
                { targetSpocId: spocId },
                { headers: { Authorization: `Bearer ${token}` } }
            );

            localStorage.setItem('token', res.data.token);
            localStorage.setItem('user', JSON.stringify(res.data.user));
            if (res.data.accounts) {
                localStorage.setItem('userAccounts', JSON.stringify(res.data.accounts));
            }
            setOpen(false);
            const switchedUser = res.data.user;
            const isCompanyUser = Boolean(switchedUser?.companyId || switchedUser?.groupName || ['spoc', 'company_hr', 'company_admin'].includes(switchedUser?.role));
            if (isCompanyUser) {
                window.location.href = '/company';
            } else if (['admin', 'superadmin', 'manager', 'recruiter', 'employee'].includes(switchedUser?.role)) {
                window.location.href = '/admin';
            } else {
                window.location.href = '/company';
            }
        } catch (err) {
            console.error('Account switch error:', err.response?.data || err.message);
            alert(err.response?.data?.error || 'Failed to switch group account. Please try again.');
        } finally {
            setLoading(false);
            setSwitchingId(null);
        }
    };

    const isCompanyPortalUser = ['spoc', 'company_hr', 'company_admin'].includes(user?.role);
    if (!isCompanyPortalUser) return null;

    const rawGroupName = user?.groupName && user?.groupName !== 'No Group' ? user?.groupName : null;
    const activeGroupLabel = rawGroupName || user?.groupIdCode || user?.groupId || user?.companyName || 'Select Group';
    const activeGroupCode = rawGroupName && user?.groupIdCode ? `(${user.groupIdCode})` : '';

    const filtered = accounts.filter(acc => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
            (acc.groupName || '').toLowerCase().includes(q) ||
            (acc.groupIdCode || '').toLowerCase().includes(q) ||
            (acc.name || '').toLowerCase().includes(q) ||
            (acc.designation || '').toLowerCase().includes(q) ||
            (acc.email || '').toLowerCase().includes(q)
        );
    });

    return (
        <div className="relative inline-block text-left" ref={dropdownRef} onMouseEnter={fetchAccounts}>
            {/* Trigger Button Matching Assigned Companies Sizing */}
            <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen(prev => !prev)}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer shadow-xs select-none ${
                    open
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-700 ring-2 ring-indigo-200'
                        : 'bg-white border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50 text-slate-700'
                }`}
                title="Click to switch group account"
            >
                <div className="w-5 h-5 rounded-md bg-indigo-100/80 flex items-center justify-center text-indigo-600 shrink-0">
                    <FontAwesomeIcon icon={faBuilding} className="text-[0.68rem]" />
                </div>
                
                <div className="flex items-center gap-1.5">
                    <span className="font-bold text-slate-800 max-w-[110px] sm:max-w-[220px] truncate" title={`${activeGroupLabel} ${activeGroupCode}`}>
                        {activeGroupLabel} {activeGroupCode}
                    </span>
                    {accounts.length > 0 && (
                        <span className="px-1.5 py-0.2 rounded-full bg-indigo-600 text-white font-black text-[0.65rem]">
                            {accounts.length}
                        </span>
                    )}
                </div>

                <FontAwesomeIcon
                    icon={faChevronDown}
                    className={`text-[0.65rem] text-slate-400 transition-transform duration-200 ${open ? 'rotate-180 text-indigo-600' : ''}`}
                />
            </button>

            {/* Dropdown Menu Card Sized like Assigned Companies */}
            {open && (
                <div className="absolute right-0 mt-2 w-84 sm:w-92 bg-white rounded-2xl shadow-xl border border-slate-100 z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
                    {/* Header Matching Assigned Companies Banner */}
                    <div className="p-3.5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between border-b border-slate-800">
                        <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-lg bg-indigo-500/30 border border-indigo-400/30 flex items-center justify-center text-indigo-300 text-xs shrink-0">
                                <FontAwesomeIcon icon={faExchangeAlt} />
                            </div>
                            <div>
                                <h4 className="text-xs font-bold text-white tracking-wide">
                                    Associated Group Accounts ({accounts.length})
                                </h4>
                                <p className="text-[0.65rem] text-indigo-200/70">Companies allocated to your account</p>
                            </div>
                        </div>
                    </div>

                    {/* Search if more than 3 accounts */}
                    {accounts.length > 3 && (
                        <div className="p-2.5 border-b border-slate-100 bg-slate-50">
                            <div className="relative">
                                <FontAwesomeIcon icon={faSearch} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs" />
                                <input
                                    type="text"
                                    value={search}
                                    onChange={e => setSearch(e.target.value)}
                                    aria-label="Search group accounts"
                                    placeholder="Search group accounts..."
                                    className="w-full pl-8 pr-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 placeholder:text-slate-400"
                                />
                            </div>
                        </div>
                    )}

                    {/* Account Items List with full message/details displayed properly */}
                    <div className="max-h-80 overflow-y-auto p-2 space-y-2 custom-scrollbar">
                        {filtered.length > 0 ? (
                            filtered.map(acc => {
                                const isSelected = acc.spocId === user?.id;
                                const isSwitching = loading && switchingId === acc.spocId;
                                const gName = acc.groupName && acc.groupName !== 'No Group' ? acc.groupName : (acc.groupIdCode || acc.name || 'Group Account');

                                return (
                                    <button
                                        key={acc.spocId}
                                        type="button"
                                        disabled={loading}
                                        onClick={() => handleSwitch(acc.spocId)}
                                        className={`w-full text-left p-3 rounded-xl flex items-start justify-between gap-3 text-xs transition-all cursor-pointer ${
                                            isSelected
                                                ? 'bg-indigo-50/90 text-indigo-950 border border-indigo-200 shadow-2xs'
                                                : 'bg-white hover:bg-slate-50/90 text-slate-700 border border-slate-200/70 hover:border-slate-300'
                                        }`}
                                    >
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <span className="font-bold text-slate-900 text-xs leading-snug break-words">
                                                    {gName}
                                                </span>
                                                {acc.groupIdCode && acc.groupIdCode !== gName && (
                                                    <span className="text-[0.65rem] font-mono px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold shrink-0">
                                                        {acc.groupIdCode}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-[0.75rem] text-slate-600 font-medium mt-1 leading-relaxed break-words">
                                                {acc.name || user?.name}
                                                {acc.designation && (
                                                    <span className="text-slate-500 font-normal"> • {acc.designation}</span>
                                                )}
                                            </div>
                                            {acc.email && (
                                                <div className="text-[0.68rem] text-slate-400 font-normal mt-0.5 break-all">
                                                    {acc.email}
                                                </div>
                                            )}
                                        </div>

                                        <div className="shrink-0 pt-0.5">
                                            {isSwitching ? (
                                                <FontAwesomeIcon icon={faSpinner} className="animate-spin text-indigo-600 text-xs" />
                                            ) : isSelected ? (
                                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[0.65rem] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                                    <FontAwesomeIcon icon={faCheck} className="text-[0.6rem]" />
                                                    Active
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[0.68rem] font-bold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors">
                                                    Switch →
                                                </span>
                                            )}
                                        </div>
                                    </button>
                                );
                            })
                        ) : (
                            <div className="py-6 px-4 text-center">
                                <p className="text-xs font-semibold text-slate-600">No group accounts found</p>
                                <p className="text-[0.7rem] text-slate-400 mt-0.5">No associated accounts matched your query.</p>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
