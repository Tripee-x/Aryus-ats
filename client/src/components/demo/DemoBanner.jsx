import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Info, X } from 'lucide-react';
import useDemoConfig from '../../hooks/useDemoConfig';
import useSession from '../../hooks/useSession';
import { useToast } from '../../hooks/useToast';
import { demoDestination, demoSessionError, startDemoSession } from '../../utils/demoSession';
import './demo.css';

const DISMISSED_KEY = 'demoBannerDismissed';

export default function DemoBanner() {
    const { demoMode, notice, accounts } = useDemoConfig();
    const { pathname } = useLocation();
    const { toast } = useToast();
    const { user } = useSession();
    const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(DISMISSED_KEY) === '1');
    const [switching, setSwitching] = useState(false);
    const barRef = useRef(null);
    const showNotice = Boolean(notice) && !dismissed;
    // The role switch stays when the notice is dismissed: it is the only way to change role in place.
    const showRoles = Boolean(user.id) && accounts.length > 0;
    const visible = demoMode && (showNotice || showRoles) && !pathname.startsWith('/video-room/');

    // The fixed top bar and sidebars move down by the banner's real height
    // (demo.css), which changes when the sentence wraps on a phone.
    useLayoutEffect(() => {
        if (!visible) return undefined;
        const root = document.documentElement;
        const measure = () => root.style.setProperty('--demo-bar', `${barRef.current?.offsetHeight || 0}px`);
        root.classList.add('has-demo-bar');
        measure();
        window.addEventListener('resize', measure);
        document.fonts?.ready.then(measure);
        return () => {
            window.removeEventListener('resize', measure);
            root.classList.remove('has-demo-bar');
            root.style.removeProperty('--demo-bar');
        };
    }, [visible, showNotice, showRoles]);

    if (!visible) return null;

    const switchRole = async (role) => {
        setSwitching(true);
        try {
            await startDemoSession(role);
            // A full load: both staff roles start at /admin, and no page may keep the last role's data.
            window.location.assign(demoDestination(role));
        } catch (err) {
            toast(demoSessionError(err), 'error');
            setSwitching(false);
        }
    };

    return (
        <div ref={barRef} className="demo-bar" role="region" aria-label="Demo">
            {showNotice && (
                <div className="demo-bar-notice">
                    <Info size={15} aria-hidden="true" />
                    <p>{notice}</p>
                    <button
                        type="button"
                        aria-label="Dismiss demo notice"
                        onClick={() => { sessionStorage.setItem(DISMISSED_KEY, '1'); setDismissed(true); }}
                    >
                        <X size={16} />
                    </button>
                </div>
            )}
            {showRoles && (
                <div className="demo-bar-roles" role="group" aria-label="Switch demo role">
                    <span>View as</span>
                    {accounts.map(({ key, label }) => (
                        <button key={key} type="button" aria-pressed={user.demoRole === key} disabled={switching || user.demoRole === key} onClick={() => switchRole(key)}>
                            {label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
