import axios from 'axios';
import { API_BASE } from '../api/apiBase';
import { safeRedirect } from './safeRedirect';

const CANDIDATE_PAGE = /^\/(candidate|mock-interview|interview|jobs\/[^/?]+\/apply)(?=[/?#]|$)/;
const STAFF_PAGE = /^\/(admin|recruiter)(?=[/?#]|$)/;
// No demo role can open the company portal, and a sign-in page is not a destination.
const NO_DEMO_ROLE = /^\/(company|company-login|login|staff-login|demo)(?=[/?#]|$)/;

// Who the page is for: 'staff', 'candidate', or null when any role may open it.
export function pageAudience(path) {
    if (CANDIDATE_PAGE.test(path || '')) return 'candidate';
    return STAFF_PAGE.test(path || '') ? 'staff' : null;
}

// Where a demo role lands: the page asked for when that role can use it, else its dashboard.
export function demoDestination(role, redirect) {
    const isCandidate = role === 'candidate';
    const path = safeRedirect(redirect);
    const audience = pageAudience(path);
    if (path && !NO_DEMO_ROLE.test(path) && (!audience || (audience === 'candidate') === isCandidate)) return path;
    return isCandidate ? '/candidate/dashboard' : '/admin';
}

// Signs this browser in as the shared demo account of a role, replacing whoever
// was signed in. `role` is the account key: manager, recruiter or candidate.
export async function startDemoSession(role) {
    const { data } = await axios.post(`${API_BASE}/demo/session`, { role });
    localStorage.clear();
    localStorage.setItem('token', data.token);
    localStorage.setItem('user', JSON.stringify({ ...data.user, demoRole: role }));
    window.dispatchEvent(new Event('auth-change'));
    return data;
}

export const demoSessionError = (err) =>
    err?.response?.data?.error || 'The demo could not be opened. Please check your connection and try again.';
