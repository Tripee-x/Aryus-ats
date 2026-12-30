import { useState, useEffect } from 'react';
import { ChevronUp } from 'lucide-react';

/**
 * Floating Scroll-to-Top button that appears at bottom-right on scroll down.
 */
export default function ScrollToTopButton({ threshold = 300 }) {
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const handleScroll = () => {
            const scrollY = window.scrollY || document.documentElement.scrollTop || document.body?.scrollTop || 0;
            setVisible(scrollY > threshold);
        };

        window.addEventListener('scroll', handleScroll, { passive: true });
        handleScroll();
        return () => window.removeEventListener('scroll', handleScroll);
    }, [threshold]);

    if (!visible) return null;

    const handleScrollTop = () => {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        if (document.documentElement) {
            document.documentElement.scrollTo({ top: 0, behavior: 'smooth' });
        }
    };

    return (
        <button
            type="button"
            onClick={handleScrollTop}
            className="fixed bottom-6 right-6 z-40 w-11 h-11 flex items-center justify-center rounded-full bg-slate-900/90 hover:bg-indigo-600 text-white shadow-xl hover:shadow-2xl hover:-translate-y-1 transition-all cursor-pointer backdrop-blur-sm border border-white/20 animate-in fade-in duration-200"
            title="Scroll to top"
            aria-label="Scroll to top"
        >
            <ChevronUp size={20} className="stroke-[2.5]" />
        </button>
    );
}
