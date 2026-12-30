import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { getCompanies } from '../../api/apiClient';
import { Building2 } from 'lucide-react';
import { PageHeader } from '../../components/common/PageHeader';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import LoadError from '../../components/common/LoadError';
import { faBuilding, faFolderPlus, faMagnifyingGlass, faPlus, faUserTie } from '@fortawesome/free-solid-svg-icons';

export default function CompanyListPage() {
    const navigate = useNavigate();
    const user = JSON.parse(localStorage.getItem('user') || '{}');
    const userRoles = Array.isArray(user?.roles) ? user.roles : (user?.role ? [user.role] : []);
    const canCreateCompany = userRoles.some(r => ['super_admin', 'company_onboarder'].includes(r));
    const [companies, setCompanies] = useState([]);
    const [search, setSearch]       = useState('');
    const [loading, setLoading]     = useState(true);
    const [error, setError]         = useState('');

    useEffect(() => {
        getCompanies()
            .then(r => setCompanies(r.data))
            .catch(err => setError(err.response?.data?.error || 'Failed to load companies'))
            .finally(() => setLoading(false));
    }, []);

    const filtered = companies.filter(c =>
        c.name.toLowerCase().includes(search.toLowerCase()) ||
        (c.industry || '').toLowerCase().includes(search.toLowerCase())
    );

    return (
        <AdminLayout>
            <PageHeader
                icon={Building2}
                eyebrow="Client Management"
                title="Companies"
                subtitle="Manage client companies, contracts, and points of contact."
                actions={canCreateCompany && (
                    <button
                        onClick={() => navigate('/admin/companies/new')}
                        className="flex items-center gap-2 h-9 px-4 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5"
                    >
                        <FontAwesomeIcon icon={faPlus} />
                        Add Company
                    </button>
                )}
            />

            <div className="mb-4">
                <div className="relative max-w-xs">
                    <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
                    <input
                        className="w-full h-9 pl-9 pr-4 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent placeholder:text-slate-400 transition-all"
                        placeholder="Search companies..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                    />
                </div>
            </div>

            {error ? <LoadError message={error} /> : loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading companies...</div>
            ) : (
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                        <div className="w-8 h-8 rounded-lg bg-orange-50 flex items-center justify-center text-orange-600 text-sm">
                            <FontAwesomeIcon icon={faBuilding} />
                        </div>
                        <div className="text-sm font-semibold text-slate-800">
                            All Companies
                            <span className="ml-2 text-xs font-medium text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">{filtered.length}</span>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-50">
                                    {['Company', 'Access Code', 'Industry', 'Jobs', 'Documents', 'Groups', 'SPOCs', 'Status', ''].map(h => (
                                        <th key={h} className="text-left text-[0.72rem] font-semibold text-slate-400 uppercase tracking-wider px-5 py-3 first:pl-6 last:pr-6">
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {filtered.length === 0 ? (
                                    <tr><td colSpan={9} className="text-center text-slate-400 py-16 text-sm">No companies found</td></tr>
                                ) : filtered.map(c => {
                                    const spocCount = c._count?.companySpocs ?? 0;
                                    const groupCount = c._count?.groups ?? 0;
                                    return (
                                    <tr
                                        key={c.id}
                                        className="hover:bg-slate-50/50 cursor-pointer transition-colors"
                                        onClick={() => navigate(`/admin/companies/${c.id}`)}
                                    >
                                        <td className="px-5 pl-6 py-3.5">
                                            <div className="font-semibold text-slate-800">{c.name}</div>
                                            {c.website && <div className="text-xs text-slate-400 mt-0.5">{c.website}</div>}
                                        </td>
                                        <td className="px-5 py-3.5">
                                            {c.portalAccessCode ? (
                                                <code className="text-xs font-mono font-bold bg-indigo-50 border border-indigo-100 text-indigo-700 px-2 py-0.5 rounded">
                                                    {c.portalAccessCode}
                                                </code>
                                            ) : (
                                                <span className="text-slate-400 text-xs">—</span>
                                            )}
                                        </td>
                                        <td className="px-5 py-3.5 text-slate-500">{c.industry || '—'}</td>
                                        <td className="px-5 py-3.5 text-slate-700 font-medium">{c._count?.jobs ?? 0}</td>
                                        <td className="px-5 py-3.5 text-slate-700 font-medium">{c._count?.documents ?? 0}</td>
                                        <td className="px-5 py-3.5">
                                            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${
                                                groupCount === 0
                                                    ? 'bg-slate-50 border-slate-200 text-slate-500'
                                                    : 'bg-blue-50 border-blue-200 text-blue-700'
                                            }`}>
                                                <FontAwesomeIcon icon={faFolderPlus} className="text-[0.6rem]" />
                                                {groupCount}
                                            </span>
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border ${
                                                spocCount === 0
                                                    ? 'bg-amber-50 border-amber-200 text-amber-700'
                                                    : 'bg-violet-50 border-violet-200 text-violet-700'
                                            }`}>
                                                <FontAwesomeIcon icon={faUserTie} className="text-[0.6rem]" />
                                                {spocCount}
                                            </span>
                                        </td>
                                        <td className="px-5 py-3.5">
                                            <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full ${
                                                c.status === 'active'
                                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                    : 'bg-red-50 text-red-600 border border-red-200'
                                            }`}>
                                                <span className={`w-1.5 h-1.5 rounded-full ${c.status === 'active' ? 'bg-emerald-500' : 'bg-red-400'}`} />
                                                {c.status}
                                            </span>
                                        </td>
                                        <td className="px-5 pr-6 py-3.5" onClick={e => e.stopPropagation()}>
                                            <button
                                                onClick={() => navigate(`/admin/companies/${c.id}`)}
                                                className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-lg transition-colors"
                                            >
                                                View
                                            </button>
                                        </td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </AdminLayout>
    );
}
