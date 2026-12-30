import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Standardized Pagination Bar across Admin and Company portals.
 *
 * Displays:
 *  - Range & count: "1–15 of 17 candidates"
 *  - Per page selector: "Per page: [15, 25, 50, 100]"
 *  - Navigation: "< Page 1 of 2 >"
 */
export default function PaginationBar({
    page = 1,
    pageSize = 15,
    totalItems = 0,
    onPageChange,
    onPageSizeChange,
    pageSizeOptions = [15, 25, 50, 100],
    itemLabel = 'candidates',
    loading = false,
    className = '',
}) {
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);

    const start = totalItems > 0 ? (safePage - 1) * pageSize + 1 : 0;
    const end = Math.min(safePage * pageSize, totalItems);


    return (
        <div
            className={`flex flex-wrap items-center justify-between gap-3 px-4 py-1.5 sm:px-5 sm:py-2 bg-white border border-slate-200 rounded-xl shadow-xs text-sm text-slate-600 min-h-[40px] ${className}`}
        >
            {/* Left side: Count and items per page */}
            <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                <span className="font-semibold text-slate-800 text-sm tracking-tight">
                    {totalItems > 0
                        ? `${start}–${end} of ${totalItems} ${totalItems === 1 ? itemLabel.replace(/ies$/, 'y').replace(/s$/, '') : itemLabel}`
                        : `0 ${itemLabel}`}
                </span>

                {onPageSizeChange && (
                    <div className="flex items-center gap-2 pl-3 sm:pl-4 border-l border-slate-200">
                        <span className="text-sm font-medium text-slate-500 whitespace-nowrap">Per page:</span>
                        <div className="inline-flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                            {pageSizeOptions.map((opt) => (
                                <button
                                    key={opt}
                                    type="button"
                                    onClick={() => onPageSizeChange(opt)}
                                    className={`h-7 px-2.5 text-xs sm:text-[13px] rounded-md transition-all cursor-pointer font-semibold ${
                                        pageSize === opt
                                            ? 'bg-indigo-600 text-white shadow-xs'
                                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
                                    }`}
                                >
                                    {opt}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* Right side: Page Navigation */}
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    disabled={safePage <= 1 || loading}
                    onClick={() => onPageChange && onPageChange(safePage - 1)}
                    className="w-7.5 h-7.5 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shadow-2xs"
                    aria-label="Previous page"
                >
                    <ChevronLeft size={16} />
                </button>
                <span className="font-semibold text-slate-800 text-sm px-1.5 whitespace-nowrap">
                    Page {safePage} of {totalPages}
                </span>
                <button
                    type="button"
                    disabled={safePage >= totalPages || loading}
                    onClick={() => onPageChange && onPageChange(safePage + 1)}
                    className="w-7.5 h-7.5 flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shadow-2xs"
                    aria-label="Next page"
                >
                    <ChevronRight size={16} />
                </button>
            </div>
        </div>
    );
}
