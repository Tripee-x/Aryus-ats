import { expect, it } from 'vitest';
import pageTitle from './pageTitles';

it.each([
    ['/', 'Ats'],
    ['/jobs', 'Jobs | Ats'],
    ['/jobs/12/apply', 'Apply | Ats'],
    ['/company-login', 'Company sign in | Ats'],
    ['/company-login/ABC', 'Company sign in | Ats'],
    ['/admin', 'Dashboard | Ats'],
    ['/admin/jobs/new', 'New job | Ats'],
    ['/company/jobs/7/edit', 'Edit job | Ats'],
    ['/admin/companies/new', 'New company | Ats'],
    ['/admin/companies/7', 'Company | Ats'],
    ['/no/such/page', 'Ats'],
])('%s is titled %s', (path, title) => {
    expect(pageTitle(path)).toBe(title);
});
