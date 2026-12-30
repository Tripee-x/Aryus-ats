import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout } from './AdminDashboardPage';
import { createWorkOrder, updateWorkOrder, uploadAgreement } from '../../api/apiClient';
import apiClient from '../../api/apiClient';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faArrowLeft, faFloppyDisk, faCloudArrowUp, faFileLines } from '@fortawesome/free-solid-svg-icons';
import { MAX_UPLOAD_LABEL, fileTooLargeMessage } from '../../utils/uploadLimits';
import { FileText } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

const CURRENCIES = ['INR', 'USD', 'GBP', 'EUR', 'AED'];
const RATE_TYPES = ['monthly', 'hourly', 'fixed', 'daily'];

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

export default function WorkOrderFormPage() {
    const navigate = useNavigate();
    const { id: applicationId } = useParams();
    const [application, setApplication] = useState(null);
    const [existingOrder, setExistingOrder] = useState(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');
    const fileRef = useRef(null);

    const [form, setForm] = useState({ rate: '', currency: 'INR', type: 'monthly', startDate: '', endDate: '', notes: '' });

    useEffect(() => {
        Promise.all([
            apiClient.get(`/applications/${applicationId}`),
            apiClient.get('/work-orders').then(r => r.data.find(o => o.applicationId === applicationId))
        ]).then(([appRes, order]) => {
            setApplication(appRes.data);
            if (order) {
                setExistingOrder(order);
                const rc = order.rateCard || {};
                setForm({ rate: rc.rate || '', currency: rc.currency || 'INR', type: rc.type || 'monthly', startDate: rc.startDate || '', endDate: rc.endDate || '', notes: order.notes || '' });
            }
        }).catch(err => setLoadError(err.response?.data?.error || 'The application could not be loaded.'))
        .finally(() => setLoading(false));
    }, [applicationId]);

    const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!form.rate) { setError('Rate is required'); return; }
        setSaving(true); setError(''); setSuccess('');
        try {
            const rateCard = { rate: form.rate, currency: form.currency, type: form.type, startDate: form.startDate, endDate: form.endDate };
            if (existingOrder) {
                await updateWorkOrder(existingOrder.id, { rateCard, notes: form.notes });
            } else {
                const app = application;
                await createWorkOrder({ applicationId, companyId: app.job?.companyId || '', jobId: app.jobId, candidateId: app.candidateId, rateCard, notes: form.notes });
            }
            setSuccess('Work order saved successfully');
            apiClient.get('/work-orders').then(r => {
                const o = r.data.find(o => o.applicationId === applicationId);
                if (o) setExistingOrder(o);
            });
        } catch (err) {
            setError(err.response?.data?.error || 'Save failed');
        } finally { setSaving(false); }
    };

    const handleAgreementUpload = async (e) => {
        const file = e.target.files[0];
        if (!file || !existingOrder) return;
        const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
        const problem = isPdf ? fileTooLargeMessage(file) : 'Only PDF files (.pdf) are allowed for agreement uploads.';
        e.target.value = '';
        if (problem) {
            setSuccess(''); setError(problem);
            return;
        }
        setUploading(true); setError(''); setSuccess('');
        try {
            const fd = new FormData();
            fd.append('file', file);
            await uploadAgreement(existingOrder.id, fd);
            setSuccess('Agreement uploaded successfully');
            apiClient.get('/work-orders').then(r => {
                const o = r.data.find(o => o.applicationId === applicationId);
                if (o) setExistingOrder(o);
            });
        } catch (err) {
            setError(err.response?.data?.error || 'Upload failed');
        } finally { setUploading(false); }
    };

    if (loadError) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;
    if (loading) return (
        <AdminLayout>
            <div className="flex items-center justify-center h-60 text-slate-400 text-sm">
                <div className="w-6 h-6 rounded-full border-[2.5px] border-slate-200 border-t-indigo-500 animate-spin mr-2" />
                Loading...
            </div>
        </AdminLayout>
    );

    const candidate = application?.candidate;
    const job = application?.job;

    return (
        <AdminLayout>
            <div className="max-w-2xl">
                <PageHeader
                    icon={FileText}
                    eyebrow="Work Order"
                    title={existingOrder ? 'Edit Work Order' : 'Create Work Order'}
                    subtitle={`${candidate?.name || 'Candidate'} — ${job?.title || 'Job'}`}
                    backButton={
                        <button onClick={() => navigate(-1)} className="flex items-center gap-2 h-9 px-4 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-semibold rounded-xl text-sm transition-colors shadow-sm">
                            <FontAwesomeIcon icon={faArrowLeft} className="text-xs" />
                            Back
                        </button>
                    }
                />

                {error && <div className="mb-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</div>}
                {success && <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm">{success}</div>}

                {/* Rate Card Form */}
                <form onSubmit={handleSubmit} className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)] mb-4">
                    <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-4">Rate Card</div>
                    <div className="grid grid-cols-3 gap-4 mb-4">
                        <div>
                            <label className={labelClass}>Rate <span className="text-red-500">*</span></label>
                            <input aria-label="Rate" className={inputClass} type="number" value={form.rate} onChange={set('rate')} placeholder="e.g. 150000" required />
                        </div>
                        <div>
                            <label className={labelClass}>Currency</label>
                            <select aria-label="Currency" className={`${inputClass} appearance-none cursor-pointer`} value={form.currency} onChange={set('currency')}>
                                {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                        </div>
                        <div>
                            <label className={labelClass}>Rate Type</label>
                            <select aria-label="Rate Type" className={`${inputClass} appearance-none cursor-pointer capitalize`} value={form.type} onChange={set('type')}>
                                {RATE_TYPES.map(t => <option key={t} value={t} className="capitalize">{t}</option>)}
                            </select>
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4 mb-4">
                        <div>
                            <label className={labelClass}>Start Date</label>
                            <input aria-label="Start Date" className={inputClass} type="date" value={form.startDate} onChange={set('startDate')} />
                        </div>
                        <div>
                            <label className={labelClass}>End Date</label>
                            <input aria-label="End Date" className={inputClass} type="date" value={form.endDate} onChange={set('endDate')} />
                        </div>
                    </div>

                    <div className="mb-4">
                        <label className={labelClass}>Notes</label>
                        <textarea aria-label="Notes"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-700 outline-none focus:ring-2 focus:ring-indigo-400 resize-none placeholder:text-slate-400"
                            value={form.notes} onChange={set('notes')} rows={3}
                            placeholder="Any additional terms or conditions…"
                        />
                    </div>

                    <div className="flex justify-end">
                        <button
                            type="submit"
                            disabled={saving}
                            className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60"
                        >
                            <FontAwesomeIcon icon={faFloppyDisk} className="text-xs" />
                            {saving ? 'Saving…' : existingOrder ? 'Update Work Order' : 'Create Work Order'}
                        </button>
                    </div>
                </form>

                {/* Agreement Document */}
                {existingOrder && (
                    <div className="bg-white border border-slate-100 rounded-2xl p-5 shadow-[0_1px_4px_rgba(15,23,42,0.06)]">
                        <div className="text-[0.72rem] font-bold text-slate-400 uppercase tracking-wider mb-4">Agreement Document</div>
                        {existingOrder.agreementUrl ? (
                            <a
                                href={existingOrder.agreementUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-2 text-sm font-semibold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 rounded-xl transition-colors mb-4"
                            >
                                <FontAwesomeIcon icon={faFileLines} className="text-xs" />
                                View Uploaded Agreement
                            </a>
                        ) : (
                            <p className="text-sm text-slate-400 mb-4">No agreement uploaded yet.</p>
                        )}
                        <input ref={fileRef} type="file" className="hidden" accept=".pdf,application/pdf" onChange={handleAgreementUpload} />
                        <button
                            onClick={() => fileRef.current?.click()}
                            disabled={uploading}
                            className="flex items-center gap-2 h-9 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-sm transition-colors disabled:opacity-60"
                        >
                            <FontAwesomeIcon icon={faCloudArrowUp} className="text-xs" />
                            {uploading ? 'Uploading…' : existingOrder.agreementUrl ? 'Replace Agreement' : 'Upload Agreement'}
                        </button>
                        <p className="mt-2 text-xs text-slate-400">PDF, up to {MAX_UPLOAD_LABEL}.</p>
                        {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
                    </div>
                )}
            </div>
        </AdminLayout>
    );
}
