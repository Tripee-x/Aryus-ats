import { useLocation } from 'react-router-dom';
import useDemoConfig from '../../hooks/useDemoConfig';
import PageLoading from '../../routing/PageLoading';
import DemoSignIn from './DemoSignIn';

// In the demo, a sign-in page is the role picker unless the visitor asked for the
// email form (?with=email). Everywhere else it is the page itself.
export default function DemoGate({ children }) {
    const { demoMode, loaded } = useDemoConfig();
    const { search } = useLocation();

    if (!loaded) return <PageLoading />;
    if (!demoMode || new URLSearchParams(search).get('with') === 'email') return children;

    return (
        <main className="demo-page">
            <span className="mk-eyebrow">Live demo</span>
            <h1>Choose a role to explore Ats.</h1>
            <p>No account or password needed. You can switch roles at any time from the bar at the top.</p>
            <DemoSignIn />
        </main>
    );
}
