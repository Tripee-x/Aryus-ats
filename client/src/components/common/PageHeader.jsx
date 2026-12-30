import React from 'react';

/**
 * Standardized PageHeader component ensuring identical layout, icon styling,
 * typography size (1.6rem), eyebrow, subtitle, and positioning across all
 * Candidate, Admin, and Company functionality pages.
 */
export function PageHeader({
    icon: Icon,
    iconNode,
    iconBg = 'bg-indigo-50 border-indigo-100/80 text-indigo-600',
    eyebrow,
    title,
    subtitle,
    actions,
    backButton,
    className = ''
}) {
    return (
        <div className={`page-header-unified flex items-start justify-between gap-4 mb-6 flex-wrap md:flex-nowrap ${className}`}>
            <div className="flex items-start gap-3.5 min-w-0">
                {/* Unified Icon / Image badge */}
                {(Icon || iconNode) && (
                    <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shadow-xs shrink-0 mt-0.5 ${iconBg}`}>
                        {iconNode ? (
                            iconNode
                        ) : (
                            <Icon size={20} strokeWidth={2.2} />
                        )}
                    </div>
                )}

                <div className="min-w-0">
                    {/* Eyebrow / Category badge */}
                    {eyebrow && (
                        <div className="text-[0.72rem] font-bold tracking-wider uppercase text-indigo-600 mb-1 leading-none">
                            {eyebrow}
                        </div>
                    )}

                    {/* Standardized Title */}
                    <h1 className="text-[1.6rem] font-black text-slate-900 tracking-tight leading-tight">
                        {title}
                    </h1>

                    {/* Standardized Subtitle */}
                    {subtitle && (
                        <p className="text-sm text-slate-500 mt-1 max-w-2xl leading-relaxed">
                            {subtitle}
                        </p>
                    )}
                </div>
            </div>

            {/* Right-aligned Actions or Controls */}
            {(actions || backButton) && (
                <div className="flex items-center gap-2.5 max-w-full md:shrink-0 self-start mt-1 md:mt-0 flex-wrap">
                    {backButton}
                    {actions}
                </div>
            )}
        </div>
    );
}

export default PageHeader;
