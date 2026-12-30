const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];

// The signed-in user's own dashboard. "/" is the public home page.
export function dashboardPath() {
    let role;
    try {
        role = JSON.parse(localStorage.getItem('user') || '{}')?.role;
    } catch {
        role = undefined;
    }
    if (!role) return '/';
    if (role === 'candidate') return '/candidate/dashboard';
    return COMPANY_ROLES.includes(role) ? '/company' : '/admin';
}
