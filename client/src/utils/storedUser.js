const parse = (raw) => {
    try {
        const user = JSON.parse(raw || '{}');
        return user && typeof user === 'object' && !Array.isArray(user) ? user : null;
    } catch {
        return null;
    }
};

let lastRaw;
let lastUser;

// The signed-in user, {} when there is none or the saved value is damaged. The
// same object comes back until the saved value changes, so it is safe as React state.
export function readStoredUser() {
    const raw = localStorage.getItem('user');
    if (lastUser && raw === lastRaw) return lastUser;
    const user = parse(raw) || {};
    lastRaw = raw;
    // The candidate sign-in answers without a role; every staff account has one.
    lastUser = user.id && !user.role ? { ...user, role: 'candidate' } : user;
    return lastUser;
}

// Many pages parse the saved user themselves and would crash on a damaged one.
// Run before the first render: the session is unusable, so sign it out.
export function dropDamagedSession() {
    if (parse(localStorage.getItem('user'))) return;
    localStorage.removeItem('user');
    localStorage.removeItem('token');
}
