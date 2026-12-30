import { useEffect, useState } from 'react';
import { CompanyLayout } from '../../components/company/CompanySidebar';
import apiClient from '../../api/apiClient';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faUser, faLock, faFloppyDisk, faBuilding } from '@fortawesome/free-solid-svg-icons';
import { Settings } from 'lucide-react';
import PageHeader from '../../components/common/PageHeader';
import LoadError from '../../components/common/LoadError';

const EMPTY_FORM = {
    name: '', email: '', phone: '', companyName: '',
    oldPassword: '', password: '', confirmPassword: ''
};

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

export default function CompanySettingsPage() {
    const [form, setForm]       = useState(EMPTY_FORM);
    const [loading, setLoading] = useState(true);
    const [message, setMessage] = useState('');
    const [saving, setSaving]   = useState(false);
    const [loadError, setLoadError] = useState('');
    const isSuccess = message.includes('successfully');

    useEffect(() => {
        apiClient.get('/user')
            .then(res => {
                const user = res.data || {};
                setForm({
                    name: user.name || '',
                    email: user.email || '',
                    phone: user.phone || '',
                    companyName: user.companyName || '',
                    oldPassword: '',
                    password: '',
                    confirmPassword: ''
                });
            })
            .catch(err => setLoadError(err.response?.data?.error || 'Your settings could not be loaded. Please refresh the page to try again.'))
            .finally(() => setLoading(false));
    }, []);

    const handleSave = async () => {
        if (form.password && form.password !== form.confirmPassword) {
            setMessage('Passwords do not match');
            return;
        }
        try {
            setSaving(true);
            setMessage('');
            const payload = {
                name: form.name,
                email: form.email,
                phone: form.phone,
                oldPassword: form.oldPassword || undefined,
                password: form.password || undefined
            };
            const res = await apiClient.put('/user/profile', payload);
            if (res.data) {
                const currentUser = JSON.parse(localStorage.getItem('user') || '{}');
                localStorage.setItem('user', JSON.stringify({
                    ...currentUser,
                    id: res.data.id,
                    email: res.data.email,
                    name: res.data.name,
                    role: res.data.role || currentUser.role
                }));
            }
            setForm(cur => ({ ...cur, oldPassword: '', password: '', confirmPassword: '' }));
            setMessage('Company SPOC settings updated successfully!');
        } catch (err) {
            setMessage(err.response?.data?.error || 'Failed to update settings');
        } finally {
            setSaving(false);
        }
    };

    return (
        <CompanyLayout>
            <div className="max-w-4xl mx-auto space-y-6 pb-12">
                {/* Header */}
                <PageHeader
                    icon={Settings}
                    eyebrow="Company Portal Settings"
                    title="Account & Security Settings"
                    subtitle={`Manage your SPOC user profile and account password for ${form.companyName || 'your company'}.`}
                />

                {message && (
                    <div role={isSuccess ? 'status' : 'alert'} className={`p-4 rounded-xl text-xs font-semibold border ${
                        isSuccess ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'
                    }`}>
                        {message}
                    </div>
                )}

                {loading ? (
                    <div className="flex items-center justify-center h-48 text-slate-400 text-sm font-medium">
                        Loading company settings…
                    </div>
                ) : loadError ? (
                    <LoadError message={loadError} />
                ) : (
                    <div className="space-y-6">
                        {/* Company Info Banner */}
                        <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-[0_1px_4px_rgba(15,23,42,0.06)] flex items-center justify-between">
                            <div className="flex items-center gap-3.5">
                                <div className="w-11 h-11 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold text-lg border border-indigo-100">
                                    <FontAwesomeIcon icon={faBuilding} />
                                </div>
                                <div>
                                    <div className="text-base font-bold text-slate-900">{form.companyName || 'Registered Company'}</div>
                                    <div className="text-xs text-slate-500">Company SPOC Access Account</div>
                                </div>
                            </div>
                        </div>

                        {/* Profile Details */}
                        <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-[0_1px_4px_rgba(15,23,42,0.06)] space-y-4">
                            <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-slate-800 font-bold text-sm">
                                <FontAwesomeIcon icon={faUser} className="text-indigo-600" />
                                SPOC Profile Details
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <label className="block">
                                    <span className={labelClass}>Full Name <span className="text-red-500">*</span></span>
                                    <input
                                        className={inputClass}
                                        value={form.name}
                                        onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                                        placeholder="Full Name"
                                    />
                                </label>
                                <label className="block">
                                    <span className={labelClass}>Email Address <span className="text-red-500">*</span></span>
                                    <input
                                        className={inputClass}
                                        type="email"
                                        value={form.email}
                                        onChange={e => setForm(f => ({ ...f, email: e.target.value }))}
                                        placeholder="spoc@company.com"
                                    />
                                </label>
                            </div>
                        </div>

                        {/* Security & Password */}
                        <div className="bg-white border border-slate-100 rounded-2xl p-6 shadow-[0_1px_4px_rgba(15,23,42,0.06)] space-y-4">
                            <div className="flex items-center gap-2 border-b border-slate-100 pb-3 text-slate-800 font-bold text-sm">
                                <FontAwesomeIcon icon={faLock} className="text-indigo-600" />
                                Change Password
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                <label className="block">
                                    <span className={labelClass}>Current Password</span>
                                    <input
                                        type="password"
                                        className={inputClass}
                                        value={form.oldPassword}
                                        onChange={e => setForm(f => ({ ...f, oldPassword: e.target.value }))}
                                        placeholder="Current Password"
                                    />
                                </label>
                                <label className="block">
                                    <span className={labelClass}>New Password</span>
                                    <input
                                        type="password"
                                        className={inputClass}
                                        value={form.password}
                                        onChange={e => setForm(f => ({ ...f, password: e.target.value }))}
                                        placeholder="New Password"
                                    />
                                </label>
                                <label className="block">
                                    <span className={labelClass}>Confirm New Password</span>
                                    <input
                                        type="password"
                                        className={inputClass}
                                        value={form.confirmPassword}
                                        onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))}
                                        placeholder="Confirm Password"
                                    />
                                </label>
                            </div>
                        </div>

                        {/* Submit Button */}
                        <div className="flex justify-end">
                            <button
                                type="button"
                                onClick={handleSave}
                                disabled={saving}
                                className="flex items-center gap-2 px-6 h-11 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold rounded-xl text-sm transition-all shadow-[0_4px_16px_rgba(99,102,241,0.3)] hover:-translate-y-0.5 disabled:opacity-60"
                            >
                                <FontAwesomeIcon icon={faFloppyDisk} />
                                {saving ? 'Saving Changes…' : 'Save Settings'}
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </CompanyLayout>
    );
}
