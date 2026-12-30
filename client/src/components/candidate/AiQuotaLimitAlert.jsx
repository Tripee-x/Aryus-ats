import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTriangleExclamation, faKey, faRotateRight, faCircleXmark } from '@fortawesome/free-solid-svg-icons';

export default function AiQuotaLimitAlert({
    onOpenUnlockModal,
    onRetry,
    provider = 'AI Provider',
    isKeyInvalid = false,
    customMessage = null,
}) {
    if (isKeyInvalid) {
        return (
            <div className="bg-red-50/95 border-2 border-red-300 rounded-2xl p-5 shadow-[0_4px_16px_rgba(239,68,68,0.12)] my-4 text-slate-800">
                <div className="flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-red-600 text-white flex items-center justify-center flex-shrink-0 text-base shadow-sm">
                        <FontAwesomeIcon icon={faCircleXmark} />
                    </div>
                    <div className="flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-red-900 text-sm">
                                ⚠️ Your AI API Key is Invalid or Has Expired
                            </span>
                            <span className="text-[10px] uppercase tracking-wider font-bold bg-red-200 text-red-900 px-2 py-0.5 rounded-full">
                                Action Required
                            </span>
                        </div>
                        <p className="text-xs text-red-800 mt-1 leading-relaxed">
                            {customMessage || (
                                <>
                                    The AI API token saved on your account for <strong>{provider}</strong> is no longer valid, has expired, or was deleted from your provider console. Please update your API key or choose another provider to continue accessing mock interviews.
                                </>
                            )}
                        </p>

                        <div className="flex items-center gap-2.5 mt-3.5 flex-wrap">
                            {onOpenUnlockModal && (
                                <button
                                    onClick={onOpenUnlockModal}
                                    className="flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl transition-all shadow-sm hover:shadow"
                                >
                                    <FontAwesomeIcon icon={faKey} className="text-[11px]" />
                                    Update / Add API Key
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="bg-amber-50/90 border-2 border-amber-300/80 rounded-2xl p-5 shadow-[0_4px_16px_rgba(245,158,11,0.12)] my-4 text-slate-800">
            <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center flex-shrink-0 text-base shadow-sm">
                    <FontAwesomeIcon icon={faTriangleExclamation} />
                </div>
                <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-amber-900 text-sm">
                            {customMessage?.includes('credit balance') || customMessage?.includes('Billing')
                                ? `⚠️ Insufficient Credit Balance (${provider})`
                                : `⚠️ AI Provider Rate Limit / Quota (${provider})`}
                        </span>
                        <span className="text-[10px] uppercase tracking-wider font-bold bg-amber-200/80 text-amber-900 px-2 py-0.5 rounded-full">
                            Warning
                        </span>
                    </div>
                    <p className="text-xs text-amber-800/90 mt-1 leading-relaxed whitespace-pre-line font-medium">
                        {customMessage || (
                            <>
                                Your selected AI provider (<strong>{provider}</strong>) has temporarily limited requests for your API key. You can wait until your provider&apos;s quota resets or use another API key/provider.
                            </>
                        )}
                    </p>

                    <div className="flex items-center gap-2.5 mt-3.5 flex-wrap">
                        {onOpenUnlockModal && (
                            <button
                                onClick={onOpenUnlockModal}
                                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl transition-all shadow-sm"
                            >
                                <FontAwesomeIcon icon={faKey} className="text-[11px]" />
                                Change AI Provider / API Key
                            </button>
                        )}
                        {onRetry && (
                            <button
                                onClick={onRetry}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-amber-100/60 border border-amber-300 text-amber-900 text-xs font-semibold rounded-xl transition-all"
                            >
                                <FontAwesomeIcon icon={faRotateRight} className="text-[11px]" />
                                Retry
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
