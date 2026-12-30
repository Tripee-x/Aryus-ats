import { useEffect } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faCheckCircle,
    faExclamationTriangle,
    faCircleXmark,
    faInfoCircle,
    faXmark
} from '@fortawesome/free-solid-svg-icons';

export default function FeedbackModal({
    isOpen,
    onClose,
    title,
    message,
    type = 'info',
    confirmText = 'OK'
}) {
    useEffect(() => {
        if (!isOpen) return;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                onClose?.();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [isOpen, onClose]);

    if (!isOpen) return null;

    const config = {
        success: {
            headerGradient: 'bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700',
            buttonClass: 'bg-emerald-600 hover:bg-emerald-700 focus:ring-emerald-300',
            icon: faCheckCircle,
            badgeBg: 'bg-white/20 text-white',
            defaultTitle: 'Success'
        },
        warning: {
            headerGradient: 'bg-gradient-to-r from-amber-500 via-yellow-600 to-amber-600',
            buttonClass: 'bg-amber-600 hover:bg-amber-700 focus:ring-amber-300',
            icon: faExclamationTriangle,
            badgeBg: 'bg-white/20 text-white',
            defaultTitle: 'Notice'
        },
        error: {
            headerGradient: 'bg-gradient-to-r from-rose-600 via-red-600 to-rose-700',
            buttonClass: 'bg-rose-600 hover:bg-rose-700 focus:ring-rose-300',
            icon: faCircleXmark,
            badgeBg: 'bg-white/20 text-white',
            defaultTitle: 'Error'
        },
        info: {
            headerGradient: 'bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-700',
            buttonClass: 'bg-indigo-600 hover:bg-indigo-700 focus:ring-indigo-300',
            icon: faInfoCircle,
            badgeBg: 'bg-white/20 text-white',
            defaultTitle: 'Information'
        }
    }[type] || {
        headerGradient: 'bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-700',
        buttonClass: 'bg-indigo-600 hover:bg-indigo-700 focus:ring-indigo-300',
        icon: faInfoCircle,
        badgeBg: 'bg-white/20 text-white',
        defaultTitle: 'Information'
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
            onClick={onClose}
        >
            <div
                className="bg-white rounded-2xl w-full max-w-md border border-slate-100 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-150"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-label={title || config.defaultTitle}
            >
                {/* Header */}
                <div className={`px-5 py-4 text-white flex items-center justify-between ${config.headerGradient}`}>
                    <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-xl ${config.badgeBg} flex items-center justify-center text-sm shrink-0 shadow-xs`}>
                            <FontAwesomeIcon icon={config.icon} />
                        </div>
                        <div>
                            <h3 className="text-sm font-black tracking-tight leading-tight text-white">
                                {title || config.defaultTitle}
                            </h3>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 text-white/90 hover:text-white flex items-center justify-center transition-colors cursor-pointer text-xs"
                        title="Close"
                        aria-label="Close"
                    >
                        <FontAwesomeIcon icon={faXmark} />
                    </button>
                </div>

                {/* Body */}
                <div className="p-6">
                    <p className="text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-line font-medium">
                        {message}
                    </p>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-end px-6 py-3.5 bg-slate-50 border-t border-slate-100">
                    <button
                        type="button"
                        onClick={onClose}
                        className={`px-5 py-2 rounded-xl text-white text-xs font-bold transition-all shadow-xs focus:ring-2 focus:outline-none cursor-pointer ${config.buttonClass}`}
                        autoFocus
                    >
                        {confirmText}
                    </button>
                </div>
            </div>
        </div>
    );
}
