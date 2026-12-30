import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { getWorkOrders, signWorkOrder } from '../../api/apiClient';
import { formatISTDate } from '../../utils/dateUtils';
import { FileText } from 'lucide-react';
import { usePermissions } from '../../hooks/usePermissions';
import { PageHeader } from '../../components/common/PageHeader';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import LoadError from '../../components/common/LoadError';
import { faFileLines, faMagnifyingGlass, faCheckDouble, faPen } from '@fortawesome/free-solid-svg-icons';

const STATUS_META = {
    draft:  { bg: 'bg-slate-100',   text: 'text-slate-600',   label: 'Draft' },
    sent:   { bg: 'bg-amber-50',    text: 'text-amber-700',   label: 'Sent' },
    signed: { bg: 'bg-indigo-50',   text: 'text-indigo-700',  label: 'Signed' },
    active: { bg: 'bg-emerald-50',  text: 'text-emerald-700', label: 'Active' },
};

function StatusBadge({ status }) {
    const m = STATUS_META[status] || STATUS_META.draft;
    return (
        <span className={`inline-block text-xs font-semibold px-2.5 py-0.5 rounded-full capitalize ${m.bg} ${m.text}`}>
            {m.label}
        </span>
    );
}

export default function WorkOrdersPage() {
    const navigate = useNavigate();
    const { hasPermission } = usePermissions();
    const canEdit = hasPermission('work_orders', 'edit');
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError]     = useState('');
    const [filter, setFilter]   = useState('');

    const load = () => {
        getWorkOrders()
            .then(r => { setOrders(r.data); setError(''); })
            .catch(err => setError(err.response?.data?.error || 'Failed to load work orders'))
            .finally(() => setLoading(false));
    };

    useEffect(load, []);

    const handleSign = async (id) => {
        if (!window.confirm('Mark this work order as signed?')) return;
        try {
            await signWorkOrder(id);
            setLoading(true);
            load();
        } catch (err) { alert(err.response?.data?.error || 'Failed to sign'); }
    };

    const filtered = orders.filter(o => {
        if (!filter) return true;
        const name    = o.application?.candidate?.name || '';
        const company = o.company?.name || '';
        const job     = o.application?.job?.title || '';
        return [name, company, job].some(s => s.toLowerCase().includes(filter.toLowerCase()));
    });

    return (
        <AdminLayout>
            <PageHeader
                icon={FileText}
                eyebrow="Operations & Contracts"
                title="Work Orders"
                subtitle="Post-selection work orders, rate cards and client agreements."
            />

            <div className="mb-4">
                <div className="relative max-w-xs">
                    <FontAwesomeIcon icon={faMagnifyingGlass} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm" />
                    <input
                        className="w-full h-9 pl-9 pr-4 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent placeholder:text-slate-400 transition-all"
                        placeholder="Search by candidate, company, job..."
                        value={filter}
                        onChange={e => setFilter(e.target.value)}
                    />
                </div>
            </div>

            {error ? <LoadError message={error} onRetry={() => { setLoading(true); load(); }} /> : loading ? (
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading...</div>
            ) : (
                <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                    <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                        <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-sm">
                            <FontAwesomeIcon icon={faFileLines} />
                        </div>
                        <div className="text-sm font-semibold text-slate-800">
                            All Work Orders
                            <span className="ml-2 text-xs font-medium text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">{filtered.length}</span>
                        </div>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-slate-50">
                                    {['Candidate', 'Company', 'Job', 'Rate Card', 'Status', 'Agreement', 'Signed At', ''].map(h => (
                                        <th key={h} className="text-left text-[0.72rem] font-semibold text-slate-400 uppercase tracking-wider px-5 py-3 first:pl-6 last:pr-6">
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {filtered.length === 0 ? (
                                    <tr><td colSpan={8} className="text-center text-slate-400 py-16 text-sm">No work orders found</td></tr>
                                ) : filtered.map(o => {
                                    const rc = o.rateCard || {};
                                    return (
                                        <tr key={o.id} className="hover:bg-slate-50/50 transition-colors">
                                            <td className="px-5 pl-6 py-3.5">
                                                <div className="font-semibold text-slate-800">{o.application?.candidate?.name || '—'}</div>
                                                <div className="text-xs text-slate-400 mt-0.5">{o.application?.candidate?.email}</div>
                                            </td>
                                            <td className="px-5 py-3.5 text-slate-600">{o.company?.name || '—'}</td>
                                            <td className="px-5 py-3.5 text-slate-600">{o.application?.job?.title || '—'}</td>
                                            <td className="px-5 py-3.5">
                                                {rc.rate ? (
                                                    <span className="font-semibold text-slate-800">
                                                        {rc.currency || 'INR'} {rc.rate} / {rc.type || 'month'}
                                                    </span>
                                                ) : <span className="text-slate-300">—</span>}
                                            </td>
                                            <td className="px-5 py-3.5"><StatusBadge status={o.status} /></td>
                                            <td className="px-5 py-3.5">
                                                {o.agreementUrl
                                                    ? <a href={o.agreementUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-indigo-600 hover:underline">View</a>
                                                    : <span className="text-slate-300">—</span>
                                                }
                                            </td>
                                            <td className="px-5 py-3.5 text-xs text-slate-400">
                                                {formatISTDate(o.signedAt)}
                                            </td>
                                            <td className="px-5 pr-6 py-3.5">
                                                {canEdit && <div className="flex gap-2">
                                                    <button
                                                        onClick={() => navigate(`/admin/applications/${o.applicationId}/work-order`)}
                                                        className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1.5 rounded-lg transition-colors"
                                                    >
                                                        <FontAwesomeIcon icon={faPen} className="text-[10px]" />
                                                        Edit
                                                    </button>
                                                    {o.status !== 'signed' && o.status !== 'active' && (
                                                        <button
                                                            onClick={() => handleSign(o.id)}
                                                            className="inline-flex items-center gap-1 text-xs font-semibold text-white bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 px-2.5 py-1.5 rounded-lg transition-all"
                                                        >
                                                            <FontAwesomeIcon icon={faCheckDouble} className="text-[10px]" />
                                                            Sign
                                                        </button>
                                                    )}
                                                </div>}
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
