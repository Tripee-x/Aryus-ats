import React, { useCallback, useRef, useState } from 'react';
import { ToastContext } from '../hooks/useToast';

const DEFAULT_DURATION = 3200;

const VARIANTS = {
    success: {
        bar:  'bg-emerald-500',
        icon: 'bg-emerald-100 text-emerald-600',
        text: 'text-emerald-900',
        sub:  'text-emerald-600',
        ring: 'ring-emerald-200',
        svg: (
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M16.704 4.153a.75.75 0 0 1 .143 1.052l-8 10.5a.75.75 0 0 1-1.127.075l-4.5-4.5a.75.75 0 0 1 1.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 0 1 1.05-.143Z" clipRule="evenodd" />
            </svg>
        )
    },
    error: {
        bar:  'bg-red-500',
        icon: 'bg-red-100 text-red-600',
        text: 'text-red-900',
        sub:  'text-red-500',
        ring: 'ring-red-200',
        svg: (
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM8.28 7.22a.75.75 0 0 0-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 1 0 1.06 1.06L10 11.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L11.06 10l1.72-1.72a.75.75 0 0 0-1.06-1.06L10 8.94 8.28 7.22Z" clipRule="evenodd" />
            </svg>
        )
    },
    warn: {
        bar:  'bg-amber-400',
        icon: 'bg-amber-100 text-amber-600',
        text: 'text-amber-900',
        sub:  'text-amber-600',
        ring: 'ring-amber-200',
        svg: (
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495ZM10 5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 5Zm0 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" clipRule="evenodd" />
            </svg>
        )
    },
    info: {
        bar:  'bg-indigo-500',
        icon: 'bg-indigo-100 text-indigo-600',
        text: 'text-indigo-900',
        sub:  'text-indigo-500',
        ring: 'ring-indigo-200',
        svg: (
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path fillRule="evenodd" d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0ZM9 9a.75.75 0 0 0 0 1.5h.253a.25.25 0 0 1 .244.304l-.459 2.066A1.75 1.75 0 0 0 10.747 15H11a.75.75 0 0 0 0-1.5h-.253a.25.25 0 0 1-.244-.304l.459-2.066A1.75 1.75 0 0 0 9.253 9H9Z" clipRule="evenodd" />
            </svg>
        )
    }
};

function Toast({ item, onDismiss }) {
    const v = VARIANTS[item.variant] || VARIANTS.info;
    return (
        <div className={`relative flex items-start gap-3 w-full bg-white rounded-xl shadow-lg ring-1 ${v.ring} overflow-hidden pl-1 pr-3 py-3`}>
            {/* Left accent bar */}
            <div className={`absolute left-0 top-0 bottom-0 w-1 ${v.bar} rounded-l-xl`} />

            {/* Icon */}
            <div className={`flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center ml-2 ${v.icon}`}>
                {v.svg}
            </div>

            {/* Message */}
            <p className={`flex-1 text-sm font-semibold leading-snug pt-0.5 ${v.text}`}>
                {item.message}
            </p>

            {/* Dismiss */}
            <button
                onClick={() => onDismiss(item.id)}
                className="flex-shrink-0 w-5 h-5 mt-0.5 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            >
                <svg viewBox="0 0 16 16" fill="currentColor" className="w-3 h-3">
                    <path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" />
                </svg>
            </button>
        </div>
    );
}

export const ToastProvider = ({ children }) => {
    const [toasts, setToasts] = useState([]);
    const timersRef = useRef(new Map());

    const removeToast = useCallback((id) => {
        setToasts(prev => prev.filter(item => item.id !== id));
        const timer = timersRef.current.get(id);
        if (timer) {
            clearTimeout(timer);
            timersRef.current.delete(id);
        }
    }, []);

    const toast = useCallback((message, variant = 'info', duration = DEFAULT_DURATION) => {
        const id = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
        setToasts(prev => [...prev, { id, message, variant }]);
        const timer = setTimeout(() => removeToast(id), duration);
        timersRef.current.set(id, timer);
        return id;
    }, [removeToast]);

    return (
        <ToastContext.Provider value={{ toast, addToast: toast, showToast: toast }}>
            {children}
            <div
                role="status"
                aria-live="polite"
                className="fixed bottom-5 right-5 z-[9999] flex flex-col gap-2.5 w-[340px] max-w-[calc(100vw-2rem)]"
            >
                {toasts.map(item => (
                    <Toast key={item.id} item={item} onDismiss={removeToast} />
                ))}
            </div>
        </ToastContext.Provider>
    );
};
