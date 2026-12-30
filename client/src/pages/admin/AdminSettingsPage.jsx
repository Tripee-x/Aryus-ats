import { useEffect, useState, useRef } from 'react';
import { AdminLayout } from './AdminDashboardPage';
import apiClient from '../../api/apiClient';
import { formatISTDateTime } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faUser, faLock, faFloppyDisk, faScaleBalanced, faCheck, faArrowTrendUp } from '@fortawesome/free-solid-svg-icons';
import { Settings } from 'lucide-react';
import LoadError from '../../components/common/LoadError';
import PageHeader from '../../components/common/PageHeader';

// Same list as LEGAL_EDITOR_ROLES in server/routes/candidateAiRoutes.js.
const LEGAL_EDITOR_ROLES = ['super_admin', 'hr_admin', 'recruitment_manager'];

const EMPTY_FORM = {
    name: '', email: '', phone: '',
    oldPassword: '', password: '', confirmPassword: ''
};

const inputClass = 'w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-sm outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400';
const labelClass = 'block text-[0.8rem] font-semibold text-slate-600 mb-1.5';

/**
 * Increment version sequence: 1.0 -> 1.1 ... -> 1.9 -> 2.0 -> 2.1 ...
 */
function getNextVersion(currentVer) {
    if (!currentVer) return 'v1.1';
    const clean = currentVer.toString().trim().replace(/^v/i, '');
    const parts = clean.split('.');
    let major = parseInt(parts[0], 10);
    let minor = parseInt(parts[1], 10);
    if (isNaN(major)) major = 1;
    if (isNaN(minor)) minor = 0;

    if (minor >= 9) {
        major += 1;
        minor = 0;
    } else {
        minor += 1;
    }
    return `v${major}.${minor}`;
}

export default function AdminSettingsPage() {
    const [form, setForm]       = useState(EMPTY_FORM);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [message, setMessage] = useState('');
    const [saving, setSaving]   = useState(false);
    const [userRole, setUserRole] = useState('');
    const isSuccess = message.includes('successfully');

    // ── Legal & Compliance Settings State ──
    const [legalSettings, setLegalSettings] = useState({
        termsVersion: 'v1.0',
        privacyVersion: 'v1.0',
        termsContent: '',
        privacyContent: '',
        updatedAt: null,
        updatedByEmail: ''
    });
    const originalLegalRef = useRef(null);

    const [savingLegal, setSavingLegal] = useState(false);
    const [legalMessage, setLegalMessage] = useState('');
    const isLegalSuccess = legalMessage.includes('successfully');
    const canEditLegal = LEGAL_EDITOR_ROLES.includes(userRole);

    useEffect(() => {
        Promise.all([
            apiClient.get('/user'),
            apiClient.get('/candidate-ai/legal-settings').catch(() => ({ data: null }))
        ])
            .then(([userRes, legalRes]) => {
                const user = userRes.data || {};
                setForm({ name: user.name || '', email: user.email || '', phone: user.phone || '', oldPassword: '', password: '', confirmPassword: '' });
                setUserRole(user.role || '');

                if (legalRes?.data) {
                    const data = {
                        termsVersion: legalRes.data.termsVersion || 'v1.0',
                        privacyVersion: legalRes.data.privacyVersion || 'v1.0',
                        termsContent: legalRes.data.termsContent || '',
                        privacyContent: legalRes.data.privacyContent || '',
                        updatedAt: legalRes.data.updatedAt,
                        updatedByEmail: legalRes.data.updatedByEmail
                    };
                    setLegalSettings(data);
                    originalLegalRef.current = data;
                }
            })
            .catch(err => setLoadError(err.response?.data?.error || 'Your settings could not be loaded.'))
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
                localStorage.setItem('user', JSON.stringify({ id: res.data.id, email: res.data.email, name: res.data.name, role: res.data.role }));
                setUserRole(res.data.role || userRole);
            }
            setForm(cur => ({ ...cur, oldPassword: '', password: '', confirmPassword: '' }));
            setMessage('Settings updated successfully!');
        } catch (err) {
            setMessage(err.response?.data?.error || 'Failed to update settings');
        } finally {
            setSaving(false);
        }
    };

    const handleTermsContentChange = (newContent) => {
        setLegalSettings(prev => ({
            ...prev,
            termsContent: newContent,
        }));
    };

    const handlePrivacyContentChange = (newContent) => {
        setLegalSettings(prev => ({
            ...prev,
            privacyContent: newContent,
        }));
    };

    const bumpTermsVersion = () => {
        setLegalSettings(l => ({ ...l, termsVersion: getNextVersion(l.termsVersion) }));
    };

    const bumpPrivacyVersion = () => {
        setLegalSettings(l => ({ ...l, privacyVersion: getNextVersion(l.privacyVersion) }));
    };

    const handleSaveLegal = async () => {
        try {
            setSavingLegal(true);
            setLegalMessage('');

            const original = originalLegalRef.current || {};
            
            // Only auto-increment version upon clicking Save & Publish if text changed
            let targetTermsVersion = legalSettings.termsVersion;
            if (original.termsContent !== undefined && legalSettings.termsContent.trim() !== (original.termsContent || '').trim()) {
                targetTermsVersion = getNextVersion(legalSettings.termsVersion);
            }

            let targetPrivacyVersion = legalSettings.privacyVersion;
            if (original.privacyContent !== undefined && legalSettings.privacyContent.trim() !== (original.privacyContent || '').trim()) {
                targetPrivacyVersion = getNextVersion(legalSettings.privacyVersion);
            }

            const payload = {
                termsVersion: targetTermsVersion,
                privacyVersion: targetPrivacyVersion,
                termsContent: legalSettings.termsContent,
                privacyContent: legalSettings.privacyContent,
            };

            const res = await apiClient.put('/candidate-ai/legal-settings', payload);
            if (res.data?.settings) {
                setLegalSettings({
                    termsVersion: res.data.settings.termsVersion,
                    privacyVersion: res.data.settings.privacyVersion,
                    termsContent: res.data.settings.termsContent || '',
                    privacyContent: res.data.settings.privacyContent || '',
                    updatedAt: res.data.settings.updatedAt,
                    updatedByEmail: res.data.settings.updatedByEmail,
                });
                originalLegalRef.current = res.data.settings;
            }
            setLegalMessage(`Legal versions and policies updated & published successfully! (Terms: ${targetTermsVersion}, Privacy: ${targetPrivacyVersion})`);
        } catch (err) {
            setLegalMessage(err.response?.data?.error || 'Failed to update legal settings');
        } finally {
            setSavingLegal(false);
        }
    };

    if (loadError) return <AdminLayout><LoadError message={loadError} /></AdminLayout>;
    if (loading) {
        return (
            <AdminLayout>
                <div className="flex items-center justify-center h-60 text-slate-400 text-sm">Loading settings...</div>
            </AdminLayout>
        );
    }

    return (
        <AdminLayout>
            <PageHeader
                icon={Settings}
                eyebrow="Administration"
                title="System & Account Settings"
                subtitle="Manage your account profile, security, and candidate legal compliance versions"
            />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                {/* ── Left Column: Profile & Password ── */}
                <div className="space-y-6">
                    {/* Profile Section */}
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                            <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-sm">
                                <FontAwesomeIcon icon={faUser} />
                            </div>
                            <div>
                                <div className="text-sm font-semibold text-slate-800">Profile</div>
                                <div className="text-xs text-slate-400 capitalize">Role: {userRole.replace('_', ' ') || 'staff'}</div>
                            </div>
                        </div>
                        <div className="px-6 py-5 grid gap-4">
                            <div>
                                <label className={labelClass}>Full Name</label>
                                <input aria-label="Full Name" className={inputClass} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Your name" />
                            </div>
                            <div>
                                <label className={labelClass}>Email address</label>
                                <input aria-label="Email address" className={inputClass} type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} />
                            </div>
                            <div>
                                <label className={labelClass}>Phone</label>
                                <input aria-label="Phone" className={inputClass} value={form.phone} onChange={e => setForm(f => ({ ...f, phone: e.target.value }))} placeholder="+1 (555) 000-0000" />
                            </div>
                        </div>
                    </div>

                    {/* Change Password Section */}
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                        <div className="flex items-center gap-3 px-6 py-4 border-b border-slate-50">
                            <div className="w-8 h-8 rounded-lg bg-amber-50 flex items-center justify-center text-amber-600 text-sm">
                                <FontAwesomeIcon icon={faLock} />
                            </div>
                            <div>
                                <div className="text-sm font-semibold text-slate-800">Change Password</div>
                                <div className="text-xs text-slate-400">Leave blank to keep current password</div>
                            </div>
                        </div>
                        <div className="px-6 py-5 grid gap-4">
                            <div>
                                <label className={labelClass}>Current Password</label>
                                <input aria-label="Current Password" className={inputClass} type="password" value={form.oldPassword} onChange={e => setForm(f => ({ ...f, oldPassword: e.target.value }))} placeholder="Required to change password" />
                            </div>
                            <div>
                                <label className={labelClass}>New Password</label>
                                <input aria-label="New Password" className={inputClass} type="password" value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} placeholder="Leave blank to keep current" />
                            </div>
                            <div>
                                <label className={labelClass}>Confirm Password</label>
                                <input aria-label="Confirm Password" className={inputClass} type="password" value={form.confirmPassword} onChange={e => setForm(f => ({ ...f, confirmPassword: e.target.value }))} placeholder="Repeat new password" />
                            </div>
                        </div>
                    </div>

                    {message && (
                        <div className={`text-sm font-medium px-4 py-3 rounded-xl border ${
                            isSuccess
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}>
                            {message}
                        </div>
                    )}

                    <div className="flex justify-end">
                        <button
                            onClick={handleSave}
                            disabled={saving}
                            className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed disabled:translate-y-0"
                        >
                            <FontAwesomeIcon icon={faFloppyDisk} />
                            {saving ? 'Saving...' : 'Save Settings'}
                        </button>
                    </div>
                </div>

                {/* ── Right Column: Candidate Consent & Legal Compliance ── */}
                {/* Publishing is limited to managers on the server (PUT /candidate-ai/legal-settings) but all staff can open this page. */}
                {canEditLegal && (<div>
                    <div className="bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-50 flex-wrap gap-2">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 rounded-lg bg-indigo-50 flex items-center justify-center text-indigo-600 text-sm">
                                    <FontAwesomeIcon icon={faScaleBalanced} />
                                </div>
                                <div>
                                    <div className="text-sm font-semibold text-slate-800">Candidate Consent & Legal Compliance</div>
                                    <div className="text-xs text-slate-400">Configure published Terms & Conditions and Privacy Policy versions that candidates accept when they add their own AI key</div>
                                </div>
                            </div>
                        </div>

                        <div className="px-6 py-5 grid gap-5">
                            {legalSettings.updatedAt && (
                                <div className="text-[11px] text-slate-400 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100 flex items-center justify-between flex-wrap gap-1">
                                    <span>
                                        Last published: <span className="font-semibold text-slate-600">{formatISTDateTime(legalSettings.updatedAt)}</span> by <span className="font-semibold text-slate-600">{legalSettings.updatedByEmail || 'Staff'}</span>
                                    </span>
                                    <span className="text-[10px] bg-indigo-50 text-indigo-700 px-2 py-0.5 rounded-full font-bold border border-indigo-200">
                                        Auto-Incremental: 1.1 ➔ 1.9 ➔ 2.0
                                    </span>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className={labelClass + ' mb-0'}>Terms Version</label>
                                        <button
                                            type="button"
                                            onClick={bumpTermsVersion}
                                            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 hover:underline"
                                            title="Raise the version (e.g., 1.1 -> 1.2 ... 1.9 -> 2.0)"
                                        >
                                            <FontAwesomeIcon icon={faArrowTrendUp} className="text-[10px]" />
                                            Next version ({getNextVersion(legalSettings.termsVersion)})
                                        </button>
                                    </div>
                                    <input
                                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-slate-100/90 text-indigo-700 font-mono font-bold text-sm outline-none cursor-not-allowed select-none transition-all"
                                        value={legalSettings.termsVersion}
                                        readOnly
                                        placeholder="e.g. v1.1"
                                    />
                                    <span className="text-[11px] text-slate-400 mt-1 block">Read-only (Increments on Save & Publish if clauses change, or via Bump)</span>
                                </div>
                                <div>
                                    <div className="flex items-center justify-between mb-1.5">
                                        <label className={labelClass + ' mb-0'}>Privacy Version</label>
                                        <button
                                            type="button"
                                            onClick={bumpPrivacyVersion}
                                            className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 hover:underline"
                                            title="Raise the version (e.g., 1.0 -> 1.1 ... 1.9 -> 2.0)"
                                        >
                                            <FontAwesomeIcon icon={faArrowTrendUp} className="text-[10px]" />
                                            Next version ({getNextVersion(legalSettings.privacyVersion)})
                                        </button>
                                    </div>
                                    <input
                                        className="w-full h-10 px-3.5 rounded-xl border border-slate-200 bg-slate-100/90 text-indigo-700 font-mono font-bold text-sm outline-none cursor-not-allowed select-none transition-all"
                                        value={legalSettings.privacyVersion}
                                        readOnly
                                        placeholder="e.g. v1.0"
                                    />
                                    <span className="text-[11px] text-slate-400 mt-1 block">Read-only (Increments on Save & Publish if clauses change, or via Bump)</span>
                                </div>
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className={labelClass + ' mb-0'}>Terms & Conditions Summary / Clauses</label>
                                    <span className="text-[10px] text-slate-400">Modifying clauses auto-increments version on Publish</span>
                                </div>
                                <textarea
                                    className="w-full p-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 min-h-[110px]"
                                    value={legalSettings.termsContent}
                                    onChange={e => handleTermsContentChange(e.target.value)}
                                    placeholder="Enter bullet points or key clauses for Terms and Conditions..."
                                />
                            </div>

                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className={labelClass + ' mb-0'}>Privacy Policy Summary / Clauses</label>
                                    <span className="text-[10px] text-slate-400">Modifying clauses auto-increments version on Publish</span>
                                </div>
                                <textarea
                                    className="w-full p-3.5 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-indigo-400 focus:border-transparent transition-all placeholder:text-slate-400 min-h-[110px]"
                                    value={legalSettings.privacyContent}
                                    onChange={e => handlePrivacyContentChange(e.target.value)}
                                    placeholder="Enter bullet points or key clauses for Privacy Policy..."
                                />
                            </div>

                            {legalMessage && (
                                <div className={`text-xs font-medium px-4 py-3 rounded-xl border flex items-center gap-2 ${
                                    isLegalSuccess
                                        ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                        : 'bg-red-50 border-red-200 text-red-700'
                                }`}>
                                    {isLegalSuccess && <FontAwesomeIcon icon={faCheck} className="text-emerald-600" />}
                                    {legalMessage}
                                </div>
                            )}

                            <div className="flex justify-end pt-1">
                                <button
                                    onClick={handleSaveLegal}
                                    disabled={savingLegal}
                                    className="flex items-center gap-2 h-10 px-5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold rounded-xl text-sm transition-all shadow-[0_2px_8px_rgba(99,102,241,0.35)] hover:-translate-y-0.5 disabled:opacity-60 disabled:cursor-not-allowed"
                                >
                                    <FontAwesomeIcon icon={faFloppyDisk} />
                                    {savingLegal ? 'Publishing...' : 'Save & Publish Legal Versions'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>)}
            </div>
        </AdminLayout>
    );
}
