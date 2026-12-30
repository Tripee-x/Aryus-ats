import { useState, useEffect } from 'react';
import apiClient from '../../api/apiClient';
import { formatISTDateTime } from '../../utils/dateUtils';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faKey, faCheck, faTriangleExclamation, faCircleInfo,
    faChevronDown, faChevronUp, faShieldHalved, faXmark,
    faClockRotateLeft, faWandMagicSparkles, faEye, faEyeSlash, faArrowRight,
    faBolt, faBrain, faScaleBalanced, faFileLines
} from '@fortawesome/free-solid-svg-icons';

const PROVIDER_METAS = {
    GOOGLE_GEMINI: {
        id: 'GOOGLE_GEMINI',
        name: 'Google Gemini',
        modelName: 'Gemini 2.5 Flash',
        tagline: 'High quality & generous free quota via Google AI Studio',
        badge: 'Recommended',
        badgeCls: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        cardBorderCls: 'hover:border-blue-400',
        activeCardCls: 'border-blue-500 bg-blue-50/50 shadow-sm',
        iconBg: 'bg-blue-600 text-white',
        icon: faWandMagicSparkles,
        keyPlaceholder: 'AIzaSy...',
        steps: [
            'Visit Google AI Studio at https://aistudio.google.com/',
            'Sign in with your Google account.',
            'Click the "Get API key" button on the left sidebar or top right.',
            'Click "Create API key in new project" (or choose an existing Google Cloud project).',
            'Copy the generated key (starts with "AIzaSy...") and paste it below.',
        ],
        docsUrl: 'https://aistudio.google.com/app/apikey',
    },
    OPENAI: {
        id: 'OPENAI',
        name: 'OpenAI',
        modelName: 'GPT-4o & GPT-4o-mini',
        tagline: 'Industry standard GPT-4o & GPT-4o-mini models',
        badge: 'Popular',
        badgeCls: 'bg-indigo-100 text-indigo-800 border-indigo-200',
        cardBorderCls: 'hover:border-emerald-400',
        activeCardCls: 'border-emerald-500 bg-emerald-50/50 shadow-sm',
        iconBg: 'bg-emerald-600 text-white',
        icon: faBrain,
        keyPlaceholder: 'sk-proj-... or sk-...',
        steps: [
            'Go to OpenAI API Keys page at https://platform.openai.com/api-keys',
            'Sign in or register an OpenAI developer account.',
            'Click "+ Create new secret key".',
            'Name your key (e.g., "ATS Mock Interviews") and submit.',
            'Copy the full secret key and paste it below.',
        ],
        docsUrl: 'https://platform.openai.com/api-keys',
    },
    GROQ: {
        id: 'GROQ',
        name: 'Groq Cloud',
        modelName: 'Llama 3.3 70B',
        tagline: 'Ultra-low latency inference with Llama 3.3 70B',
        badge: 'Ultra Fast',
        badgeCls: 'bg-amber-100 text-amber-800 border-amber-200',
        cardBorderCls: 'hover:border-orange-400',
        activeCardCls: 'border-orange-500 bg-orange-50/50 shadow-sm',
        iconBg: 'bg-orange-600 text-white',
        icon: faBolt,
        keyPlaceholder: 'gsk_...',
        steps: [
            'Visit Groq Console at https://console.groq.com/keys',
            'Sign in with Google, GitHub, or email.',
            'Click "Create API Key" in the API Keys section.',
            'Provide a key name and copy the generated token.',
            'Paste your Groq API key (starts with "gsk_...") below.',
        ],
        docsUrl: 'https://console.groq.com/keys',
    },
    ANTHROPIC: {
        id: 'ANTHROPIC',
        name: 'Anthropic Claude',
        modelName: 'Claude 3.5 Haiku',
        tagline: 'Nuanced conversational reasoning with Claude 3.5 Haiku',
        badge: 'Advanced',
        badgeCls: 'bg-purple-100 text-purple-800 border-purple-200',
        cardBorderCls: 'hover:border-purple-400',
        activeCardCls: 'border-purple-500 bg-purple-50/50 shadow-sm',
        iconBg: 'bg-purple-600 text-white',
        icon: faBrain,
        keyPlaceholder: 'sk-ant-...',
        steps: [
            'Visit Anthropic Console at https://console.anthropic.com/settings/keys',
            'Sign in or create an Anthropic developer account.',
            'Navigate to Settings -> API Keys.',
            'Click "Create Key", give it a name, and copy the key string.',
            'Paste your Anthropic key (starts with "sk-ant-...") below.',
        ],
        docsUrl: 'https://console.anthropic.com/settings/keys',
    },
};

export default function UnlockMockInterviewsModal({ isOpen, onClose, onSuccess, initialStatusData = null }) {
    const [statusData, setStatusData] = useState(() => {
        if (initialStatusData) return initialStatusData;
        try {
            const cached = localStorage.getItem('candidate_ai_status');
            return cached ? JSON.parse(cached) : null;
        } catch {
            return null;
        }
    });

    const [selectedProvider, setSelectedProvider] = useState(() => {
        return initialStatusData?.activeCredential?.provider ||
            (() => {
                try {
                    const cached = localStorage.getItem('candidate_ai_status');
                    return cached ? JSON.parse(cached)?.activeCredential?.provider : null;
                } catch {
                    return null;
                }
            })() || 'GOOGLE_GEMINI';
    });

    const [apiKey, setApiKey]                     = useState('');
    const [showKey, setShowKey]                   = useState(false);
    const [consentChecked, setConsentChecked]     = useState(false);
    const [showSteps, setShowSteps]               = useState(false);
    const [showHistory, setShowHistory]           = useState(false);
    const [activeLegalModal, setActiveLegalModal] = useState(null); // 'terms' | 'privacy' | null

    const [validating, setValidating]             = useState(false);
    const [errorMsg, setErrorMsg]                 = useState('');
    const [isQuotaError, setIsQuotaError]         = useState(false);
    const [successMsg, setSuccessMsg]             = useState('');

    const activeMeta = PROVIDER_METAS[selectedProvider] || PROVIDER_METAS.GOOGLE_GEMINI;

    useEffect(() => {
        if (initialStatusData) {
            setStatusData(initialStatusData);
            if (initialStatusData.activeCredential?.provider) {
                setSelectedProvider(initialStatusData.activeCredential.provider);
            }
        }
    }, [initialStatusData]);

    // Load candidate AI status & consent versions
    const fetchStatus = async () => {
        try {
            const res = await apiClient.get('/candidate-ai/status');
            setStatusData(res.data);
            try {
                localStorage.setItem('candidate_ai_status', JSON.stringify(res.data));
            } catch { /* storage is full or blocked: the cache is optional */ }
            if (res.data?.activeCredential?.provider) {
                setSelectedProvider(res.data.activeCredential.provider);
            }
        } catch (err) {
            console.error('Failed to load AI status:', err);
        }
    };

    useEffect(() => {
        if (isOpen) {
            setApiKey('');
            setShowKey(false);
            setConsentChecked(false);
            setShowSteps(false);
            setShowHistory(false);
            setErrorMsg('');
            setSuccessMsg('');
            setIsQuotaError(false);
            setValidating(false);
            
            const activeProv = initialStatusData?.activeCredential?.provider ||
                statusData?.activeCredential?.provider ||
                (() => {
                    try {
                        const cached = localStorage.getItem('candidate_ai_status');
                        return cached ? JSON.parse(cached)?.activeCredential?.provider : null;
                    } catch {
                        return null;
                    }
                })() || 'GOOGLE_GEMINI';

            setSelectedProvider(activeProv);
            setActiveLegalModal(null);
            fetchStatus();
        }
    }, [isOpen]);

    if (!isOpen) return null;

    const termsVersion = statusData?.currentVersions?.termsVersion || 'v1.0';
    const privacyVersion = statusData?.currentVersions?.privacyVersion || 'v1.0';
    const termsContent = statusData?.currentVersions?.termsContent || `• AES-256-GCM Private Key Encryption: Your API credentials are cryptographically encrypted using AES-256-GCM before being stored in the database vault.
• Account-Exclusive Practice Execution: Your API token is used solely to generate AI interviewer prompts, questions, and performance evaluations for your own practice sessions.
• Strict Data Privacy & Non-Sharing: Your API credentials will never be shared with recruiters, hiring managers, other candidates, or used for third-party batch operations.
• Full Candidate Control & Revocation: You retain full ownership of your credentials and can update, change provider, or revoke/deactivate your key at any time.
• Direct Provider Billing: API token usage is consumed directly under your provider account (Google Gemini, OpenAI, Groq, Anthropic) according to their respective pricing tiers.`;

    const privacyContent = statusData?.currentVersions?.privacyContent || `• Purpose of Processing: Technical interview questions and evaluation rubrics are generated strictly using role requirements and your submitted mock interview context.
• Zero Plaintext Token Storage: Decryption occurs ephemerally in-memory only during active interview generation and is never logged in plaintext.
• Immutable Consent Audit Trail: Consent timestamps, legal version numbers, IP address, and provider choices are preserved in audit records for compliance verification.
• Right to Erasure & Deactivation: Candidates can deactivate their stored credentials at any time, immediately neutralizing them from any future execution.
• Candidate Access & Transparency: You have complete visibility into which AI provider and token is active on your practice profile.`;

    const handleValidateAndSave = async () => {
        if (!apiKey.trim()) {
            setErrorMsg('Please enter your AI provider API token.');
            return;
        }
        if (!consentChecked) {
            setErrorMsg('You must provide consent and accept the Terms and Privacy Policy to continue.');
            return;
        }

        setValidating(true);
        setErrorMsg('');
        setIsQuotaError(false);
        setSuccessMsg('');

        try {
            const payload = {
                provider: selectedProvider,
                apiKey: apiKey.trim(),
                consent: true,
                termsVersion,
                privacyVersion,
            };

            const res = await apiClient.post('/candidate-ai/credentials', payload);
            setSuccessMsg(res.data.message || 'API token verified and encrypted successfully! Your mock interviews are now unlocked.');
            setApiKey('');
            await fetchStatus();

            setTimeout(() => {
                if (onSuccess) onSuccess(res.data.credential);
                onClose();
            }, 1200);
        } catch (err) {
            const data = err.response?.data;
            if (data?.isQuotaLimit) {
                setIsQuotaError(true);
            }
            setErrorMsg(data?.error || err.message || 'Token validation failed. Please check your API key.');
        } finally {
            setValidating(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto animate-fadeIn">
            <div role="dialog" aria-modal="true" aria-label="Unlock more mock interviews" className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-2xl overflow-hidden my-6 transition-all transform animate-scaleUp">
                
                {/* ── Header ── */}
                <div className="relative bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-6 sm:p-7">
                    <button
                        onClick={onClose}
                        className="absolute right-5 top-5 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white/80 hover:text-white flex items-center justify-center transition-colors"
                        aria-label="Close"
                    >
                        <FontAwesomeIcon icon={faXmark} />
                    </button>

                    <div className="flex items-center gap-3 mb-2">
                        <div className="w-10 h-10 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-400">
                            <FontAwesomeIcon icon={faKey} className="text-lg" />
                        </div>
                        <div>
                            <span className="text-[10px] uppercase font-black tracking-widest text-indigo-300">
                                Use your own AI key
                            </span>
                            <h2 className="text-xl font-bold text-white tracking-tight">
                                Unlock More Mock Interviews
                            </h2>
                        </div>
                    </div>

                    <p className="text-xs text-slate-300/90 leading-relaxed mt-2 max-w-xl">
                        Connect your own AI API token with encrypted storage to unlock practice interview sessions.
                    </p>

                    {statusData?.activeCredential && (
                        <div className="mt-4 inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-xs font-semibold shadow-inner">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                            <span>Currently Active AI: <strong className="text-white">{statusData.activeCredential.provider}</strong> ({PROVIDER_METAS[statusData.activeCredential.provider]?.modelName || 'Active AI Model'})</span>
                            <span className="text-[11px] text-emerald-300/80 font-mono">({statusData.activeCredential.maskedKey})</span>
                        </div>
                    )}
                </div>

                <div className="p-6 sm:p-7 space-y-6 max-h-[75vh] overflow-y-auto">

                    {/* ── Step 1: Choose AI Provider ── */}
                    <div>
                        <div className="flex items-center justify-between mb-3">
                            <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                                1. Select Your AI Provider
                            </label>
                            {statusData?.consentHistory?.length > 0 && (
                                <button
                                    onClick={() => setShowHistory(!showHistory)}
                                    className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1.5"
                                >
                                    <FontAwesomeIcon icon={faClockRotateLeft} className="text-[11px]" />
                                    {showHistory ? 'Hide Consent History' : 'View Consent History'}
                                </button>
                            )}
                        </div>

                        {/* Historical Consents Dropdown / View */}
                        {showHistory && (
                            <div className="mb-4 bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs">
                                <div className="font-bold text-slate-800 mb-2 flex items-center gap-1.5">
                                    <FontAwesomeIcon icon={faShieldHalved} className="text-indigo-600" />
                                    Historical Consent & Version Records
                                </div>
                                <div className="space-y-2 max-h-36 overflow-y-auto pr-1">
                                    {statusData.consentHistory.map((h) => (
                                        <div key={h.id} className="p-2.5 bg-white rounded-xl border border-slate-200 flex justify-between items-center">
                                            <div>
                                                <div className="font-semibold text-slate-800">
                                                    Provider: {h.provider} {h.isActive ? <span className="text-[10px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded-full font-bold ml-1">Active</span> : <span className="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded-full font-medium ml-1">Archived</span>}
                                                </div>
                                                <div className="text-[11px] text-slate-400 mt-0.5">
                                                    Terms: {h.termsVersion} · Privacy: {h.privacyVersion} · {formatISTDateTime(h.consentTime)}
                                                </div>
                                            </div>
                                            <span className="text-emerald-600 font-bold text-[11px]">Consent: TRUE</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Object.values(PROVIDER_METAS).map((prov) => {
                                const isSelected = selectedProvider === prov.id;
                                const isCurrentActive = statusData?.activeCredential?.provider === prov.id;
                                return (
                                    <button
                                        type="button"
                                        aria-pressed={isSelected}
                                        key={prov.id}
                                        onClick={() => {
                                            setSelectedProvider(prov.id);
                                            setErrorMsg('');
                                        }}
                                        className={`text-left p-3.5 rounded-2xl border-2 cursor-pointer transition-all relative ${prov.cardBorderCls} ${
                                            isSelected ? prov.activeCardCls : 'border-slate-100 bg-white hover:bg-slate-50/60'
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2.5">
                                                <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-xs font-bold ${prov.iconBg}`}>
                                                    <FontAwesomeIcon icon={prov.icon} />
                                                </div>
                                                <div>
                                                    <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="font-bold text-slate-900 text-sm">{prov.name}</span>
                                                        {isCurrentActive && (
                                                            <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500 text-white shadow-sm inline-flex items-center gap-1">
                                                                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                                                                Current Active
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-1.5 mt-0.5">
                                                        <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-md border ${prov.badgeCls}`}>
                                                            {prov.badge}
                                                        </span>
                                                        <span className="text-[10px] font-semibold text-slate-500">
                                                            {prov.modelName}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>
                                            <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center text-[10px] flex-shrink-0 ${
                                                isSelected ? 'bg-indigo-600 border-indigo-600 text-white' : 'border-slate-300 bg-white'
                                            }`}>
                                                {isSelected && <FontAwesomeIcon icon={faCheck} />}
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-slate-500 mt-2 leading-tight">
                                            {prov.tagline}
                                        </p>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* ── Step 2: Show steps to create a token (Accordion) ── */}
                    <div className="bg-slate-50 border border-slate-200 rounded-2xl overflow-hidden transition-all">
                        <button
                            type="button"
                            onClick={() => setShowSteps(!showSteps)}
                            className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-100/60 transition-colors"
                        >
                            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                                <FontAwesomeIcon icon={faCircleInfo} className="text-indigo-600" />
                                <span>How to generate {activeMeta.name} API token?</span>
                                <span className="text-[10px] font-normal text-slate-500">
                                    (Click to {showSteps ? 'hide' : 'view'} steps)
                                </span>
                            </div>
                            <FontAwesomeIcon icon={showSteps ? faChevronUp : faChevronDown} className="text-xs text-slate-400" />
                        </button>

                        {showSteps && (
                            <div className="px-4 pb-4 pt-1 border-t border-slate-200/80 bg-white text-xs text-slate-700 space-y-2">
                                <ol className="list-decimal list-inside space-y-1.5 text-slate-600">
                                    {activeMeta.steps.map((step, idx) => (
                                        <li key={idx} className="leading-relaxed">
                                            {step}
                                        </li>
                                    ))}
                                </ol>
                                <div className="pt-2">
                                    <a
                                        href={activeMeta.docsUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 hover:text-indigo-800 underline"
                                    >
                                        Open {activeMeta.name} Developer Console
                                        <FontAwesomeIcon icon={faArrowRight} className="text-[10px]" />
                                    </a>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ── Step 3: Enter API Token ── */}
                    <div>
                        <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                            2. Enter Your {activeMeta.name} API Token
                        </label>
                        <div className="relative">
                            <input
                                type={showKey ? 'text' : 'password'}
                                value={apiKey}
                                onChange={(e) => setApiKey(e.target.value)}
                                aria-label={`${activeMeta.name} API token`}
                                autoComplete="off"
                                placeholder={`Paste your ${activeMeta.name} token (${activeMeta.keyPlaceholder})`}
                                className="w-full h-11 pl-4 pr-12 rounded-xl border border-slate-200 text-sm text-slate-800 bg-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                            />
                            <button
                                type="button"
                                onClick={() => setShowKey(!showKey)}
                                aria-label={showKey ? 'Hide token' : 'Show token'}
                                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-sm"
                            >
                                <FontAwesomeIcon icon={showKey ? faEyeSlash : faEye} />
                            </button>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-1.5">
                            Encrypted with AES-256-GCM. Used strictly when you take mock interviews.
                        </p>
                    </div>

                    {/* ── Step 4: Consent & Terms Acceptance ── */}
                    <div className="bg-gradient-to-br from-slate-50 to-indigo-50/40 border border-slate-200 rounded-2xl p-4">
                        <div className="flex items-start gap-3">
                            <input
                                id="candidate-ai-consent"
                                type="checkbox"
                                checked={consentChecked}
                                onChange={(e) => setConsentChecked(e.target.checked)}
                                className="w-4 h-4 mt-0.5 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                            />
                            <label htmlFor="candidate-ai-consent" className="text-xs text-slate-700 cursor-pointer leading-relaxed">
                                <strong>I give my explicit consent</strong> to encrypt and store my {activeMeta.name} API token in the database to be used exclusively on my account for mock interview sessions. I accept the updated{' '}
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setActiveLegalModal('terms');
                                    }}
                                    className="font-bold text-indigo-600 hover:text-indigo-800 underline decoration-indigo-300 hover:decoration-indigo-600 transition-colors inline"
                                >
                                    Terms and Conditions ({termsVersion})
                                </button>{' '}
                                and{' '}
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setActiveLegalModal('privacy');
                                    }}
                                    className="font-bold text-indigo-600 hover:text-indigo-800 underline decoration-indigo-300 hover:decoration-indigo-600 transition-colors inline"
                                >
                                    Privacy Policy ({privacyVersion})
                                </button>.
                            </label>
                        </div>
                    </div>

                    {/* ── Errors / Success Messages ── */}
                    {errorMsg && (
                        <div className={`p-4 rounded-2xl text-xs font-semibold border flex items-start gap-3 ${
                            isQuotaError
                                ? 'bg-amber-50 border-amber-300 text-amber-900'
                                : 'bg-red-50 border-red-200 text-red-700'
                        }`}>
                            <FontAwesomeIcon icon={faTriangleExclamation} className="mt-0.5 text-sm flex-shrink-0" />
                            <div className="whitespace-pre-line leading-relaxed">
                                {errorMsg}
                            </div>
                        </div>
                    )}

                    {successMsg && (
                        <div className="p-4 rounded-2xl text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-3">
                            <FontAwesomeIcon icon={faCheck} className="text-emerald-600 text-sm" />
                            <div>{successMsg}</div>
                        </div>
                    )}

                    {/* ── Actions ── */}
                    <div className="flex items-center justify-end gap-3 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={validating}
                            className="px-5 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleValidateAndSave}
                            disabled={validating || !apiKey.trim() || !consentChecked}
                            className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-bold transition-all shadow-[0_4px_16px_rgba(99,102,241,0.35)] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                        >
                            {validating ? (
                                <>
                                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                    <span>Validating API Token...</span>
                                </>
                            ) : (
                                <>
                                    <FontAwesomeIcon icon={faShieldHalved} />
                                    <span>Validate & Unlock Mock Interviews</span>
                                </>
                            )}
                        </button>
                    </div>

                </div>
            </div>

            {/* ── Legal Details Dialog Popup (Terms & Privacy) ── */}
            {activeLegalModal && (
                <div className="fixed inset-0 z-[60] bg-slate-950/70 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn">
                    <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-lg overflow-hidden animate-scaleUp">
                        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50">
                            <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center text-sm">
                                    <FontAwesomeIcon icon={activeLegalModal === 'terms' ? faScaleBalanced : faFileLines} />
                                </div>
                                <div>
                                    <h3 className="text-sm font-bold text-slate-900">
                                        {activeLegalModal === 'terms' ? 'Terms & Conditions' : 'Privacy Policy'}
                                    </h3>
                                    <span className="text-[11px] font-semibold text-indigo-600">
                                        Version {activeLegalModal === 'terms' ? termsVersion : privacyVersion}
                                    </span>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setActiveLegalModal(null)}
                                aria-label="Close"
                                className="w-7 h-7 rounded-full bg-slate-200/70 hover:bg-slate-200 text-slate-600 flex items-center justify-center text-xs transition-colors"
                            >
                                <FontAwesomeIcon icon={faXmark} />
                            </button>
                        </div>

                        <div className="p-6 max-h-[60vh] overflow-y-auto space-y-4">
                            <div className="text-xs text-slate-700 leading-relaxed whitespace-pre-line bg-slate-50/80 p-4 rounded-2xl border border-slate-200/80">
                                {activeLegalModal === 'terms' ? termsContent : privacyContent}
                            </div>
                        </div>

                        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end">
                            <button
                                type="button"
                                onClick={() => setActiveLegalModal(null)}
                                className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all shadow-sm"
                            >
                                I Understand & Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
