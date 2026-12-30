import { useSearchParams } from 'react-router-dom';
import { Upload } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import { AdminLayout } from './AdminDashboardPage';
import { SingleUploadPanel } from './ManualUploadPage';
import { BulkUploadPanel } from './BulkUploadPage';

// One page for one resume or many: both panels send staff
// submissions down the same screening path. ?mode= picks the panel and ?jobId=
// carries the chosen job across the switch.
export default function UploadResumesPage({ initialMode = 'single' }) {
    const [params, setParams] = useSearchParams();
    const mode = params.get('mode') === 'bulk' ? 'bulk' : (params.get('mode') === 'single' ? 'single' : initialMode);
    const jobId = params.get('jobId') || '';
    const setMode = (m) => setParams((p) => { const n = new URLSearchParams(p); n.set('mode', m); return n; });
    const setJobId = (id) => setParams((p) => {
        const n = new URLSearchParams(p);
        if (id) n.set('jobId', id); else n.delete('jobId');
        return n;
    }, { replace: true });
    return (
        <AdminLayout>
            <PageHeader icon={Upload} eyebrow="Candidates" title="Upload resumes" subtitle="One resume or many; both go through the same screening." />
            <div role="tablist" aria-label="Upload mode" className="mb-5 inline-flex rounded-xl border border-slate-200 bg-white p-1">
                {[['single', 'Single resume'], ['bulk', 'Bulk upload']].map(([m, label]) => (
                    <button key={m} role="tab" aria-selected={mode === m} type="button" onClick={() => setMode(m)}
                        className={`px-4 py-1.5 text-sm font-semibold rounded-lg ${mode === m ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{label}</button>
                ))}
            </div>
            {mode === 'bulk'
                ? <BulkUploadPanel key="bulk" initialJobId={jobId} onJobChange={setJobId} />
                : <SingleUploadPanel key="single" initialJobId={jobId} onJobChange={setJobId} />}
        </AdminLayout>
    );
}
