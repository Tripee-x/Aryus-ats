import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import useDemoConfig from '../../hooks/useDemoConfig';
import { usePermissions } from '../../hooks/usePermissions';
import { demoDestination, demoSessionError, pageAudience, startDemoSession } from '../../utils/demoSession';
import './demo.css';

const DESCRIPTIONS = {
    manager: 'See every job and applicant, create jobs, set the screening rules and move candidates through hiring.',
    recruiter: 'Upload resumes, review scored applicants and follow interviews for your assigned companies.',
    candidate: 'Browse open jobs, apply with a resume, and follow your applications, tasks and mock interviews.',
};

const HINTS = {
    staff: 'The page you opened is for recruitment staff. Choose a staff role to continue to it.',
    candidate: 'The page you opened is for candidates. Choose Candidate to continue to it.',
};

// Opens the demo as a role with one click. `only` limits it to one role, and
// `onSuccess` replaces the navigation (the sign-in dialog on a job page).
export default function DemoSignIn({ only, onSuccess }) {
    const { accounts } = useDemoConfig();
    const { refreshPermissions } = usePermissions();
    const navigate = useNavigate();
    const { pathname, search } = useLocation();
    const [opening, setOpening] = useState(null);
    const [error, setError] = useState('');

    const redirect = only ? pathname : new URLSearchParams(search).get('redirect');
    const hint = only ? null : HINTS[pageAudience(redirect)];

    const open = async (role) => {
        setOpening(role);
        setError('');
        try {
            const session = await startDemoSession(role);
            await refreshPermissions();
            if (onSuccess) onSuccess(session);
            else navigate(demoDestination(role, redirect), { replace: Boolean(redirect) });
        } catch (err) {
            setError(demoSessionError(err));
        } finally {
            setOpening(null);
        }
    };

    return (
        <section className="demo-signin" aria-label="Choose a demo role">
            {hint && <p className="demo-signin-hint">{hint}</p>}
            {error && <p className="demo-signin-error" role="alert">{error}</p>}
            <div className="demo-roles">
                {accounts.filter(({ key }) => !only || key === only).map(({ key, label }) => (
                    <button key={key} type="button" disabled={opening !== null} onClick={() => open(key)}>
                        <b>{label}</b>
                        <span>{DESCRIPTIONS[key]}</span>
                        <em>{opening === key ? 'Opening…' : 'Open the demo'} <ArrowRight size={15} aria-hidden="true" /></em>
                    </button>
                ))}
            </div>
            <p className="demo-signin-own">
                Prefer your own test account? <Link to="/register">Register as a candidate</Link> or{' '}
                <Link to={`/login?with=email${redirect ? `&redirect=${encodeURIComponent(redirect)}` : ''}`}>sign in with email</Link>.
            </p>
        </section>
    );
}
