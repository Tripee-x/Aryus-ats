import { Suspense, useEffect, useState } from 'react';
import { Routes, Route, Navigate, Link, useLocation } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faBell, faRightFromBracket, faBriefcase, faColumns, faClipboardList, faMicrophone } from '@fortawesome/free-solid-svg-icons';
import AtsLogo from './assets/ats-logo.svg';
import GroupSwitcherDropdown from './components/GroupSwitcherDropdown';
import StaffAssignedCompaniesDropdown from './components/StaffAssignedCompaniesDropdown';
import NotificationDropdown from './components/common/NotificationDropdown';
import { usePermissions } from './hooks/usePermissions';
import { useNotifications } from './hooks/useNotifications';
import useDemoConfig from './hooks/useDemoConfig';
import useSession from './hooks/useSession';
import lazyPage from './routing/lazyPage';
import PageLoading from './routing/PageLoading';
import { readStoredUser } from './utils/storedUser';
// staff-portal.css restyles these pages, so it has to come after them (see App.jsx).
import './pages/admin/ClientPoolPage.css';
import './components/ats/ClientPoolInsights.css';
import './pages/admin/JobRecommendationsPage.css';
import './pages/admin/OpportunityPoolPage.css';
import './pages/candidate/CandidateDashboardPage.css';
import './staff-portal.css';

const NewInterviewPage = lazyPage('NewInterviewPage', () => import('./pages/NewInterviewPage'));
const ChatInterviewPage = lazyPage('ChatInterviewPage', () => import('./pages/ChatInterviewPage'));
const MCQInterviewPage = lazyPage('MCQInterviewPage', () => import('./pages/MCQInterviewPage'));
const VideoRecordingPage = lazyPage('VideoRecordingPage', () => import('./pages/VideoRecordingPage'));
const ReportPage = lazyPage('ReportPage', () => import('./pages/ReportPage'));
const InterviewHistoryPage = lazyPage('InterviewHistoryPage', () => import('./pages/InterviewHistoryPage'));
const InterviewLandingPage = lazyPage('InterviewLandingPage', () => import('./pages/InterviewLandingPage'));
const AssignInterviewPage = lazyPage('AssignInterviewPage', () => import('./pages/AssignInterviewPage'));
const AdminDashboardPage = lazyPage('AdminDashboardPage', () => import('./pages/admin/AdminDashboardPage'));
const JobsListPage = lazyPage('JobsListPage', () => import('./pages/admin/JobsListPage'));
const JobFormPage = lazyPage('JobFormPage', () => import('./pages/admin/JobFormPage'));
const ScreeningRubricPage = lazyPage('ScreeningRubricPage', () => import('./pages/admin/ScreeningRubricPage'));
const ApplicantsPage = lazyPage('ApplicantsPage', () => import('./pages/admin/ApplicantsPage'));
const CandidateDetailPage = lazyPage('CandidateDetailPage', () => import('./pages/admin/CandidateDetailPage'));
const CandidateProfilePage = lazyPage('CandidateProfilePage', () => import('./pages/admin/CandidateProfilePage'));
const InterviewManagementPage = lazyPage('InterviewManagementPage', () => import('./pages/admin/InterviewManagementPage'));
const UploadResumesPage = lazyPage('UploadResumesPage', () => import('./pages/admin/UploadResumesPage'));
const MyReviewsPage = lazyPage('MyReviewsPage', () => import('./pages/admin/MyReviewsPage'));
const AdminSettingsPage = lazyPage('AdminSettingsPage', () => import('./pages/admin/AdminSettingsPage'));
const StaffManagementPage = lazyPage('StaffManagementPage', () => import('./pages/admin/StaffManagementPage'));
const FollowUpsPage = lazyPage('FollowUpsPage', () => import('./pages/admin/FollowUpsPage'));
const CompanyListPage = lazyPage('CompanyListPage', () => import('./pages/admin/CompanyListPage'));
const CompanyFormPage = lazyPage('CompanyFormPage', () => import('./pages/admin/CompanyFormPage'));
const CompanyDetailPage = lazyPage('CompanyDetailPage', () => import('./pages/admin/CompanyDetailPage'));
const WorkOrdersPage = lazyPage('WorkOrdersPage', () => import('./pages/admin/WorkOrdersPage'));
const WorkOrderFormPage = lazyPage('WorkOrderFormPage', () => import('./pages/admin/WorkOrderFormPage'));
const VolumeHiringPage = lazyPage('VolumeHiringPage', () => import('./pages/admin/VolumeHiringPage'));
const ClientFeedbackPage = lazyPage('ClientFeedbackPage', () => import('./pages/admin/ClientFeedbackPage'));
const ClientTrackerPage = lazyPage('ClientTrackerPage', () => import('./pages/admin/ClientTrackerPage'));
const AiUsagePage = lazyPage('AiUsagePage', () => import('./pages/admin/AiUsagePage'));
const ClientPoolPage = lazyPage('ClientPoolPage', () => import('./pages/admin/ClientPoolPage'));
const OpportunityPoolPage = lazyPage('OpportunityPoolPage', () => import('./pages/admin/OpportunityPoolPage'));
const JobRecommendationsPage = lazyPage('JobRecommendationsPage', () => import('./pages/admin/JobRecommendationsPage'));
const RolesPermissionsPage = lazyPage('RolesPermissionsPage', () => import('./pages/admin/RolesPermissionsPage'));
const ApplicationFormPage = lazyPage('ApplicationFormPage', () => import('./pages/candidate/ApplicationFormPage'));
const CandidateDashboardPage = lazyPage('CandidateDashboardPage', () => import('./pages/candidate/CandidateDashboardPage'));
const CandidateApplicationsPage = lazyPage('CandidateApplicationsPage', () => import('./pages/candidate/CandidateApplicationsPage'));
const CandidateApplicationDetailPage = lazyPage('CandidateApplicationDetailPage', () => import('./pages/candidate/CandidateApplicationDetailPage'));
const CandidateTasksPage = lazyPage('CandidateTasksPage', () => import('./pages/candidate/CandidateTasksPage'));
const CandidateSettingsPage = lazyPage('CandidateSettingsPage', () => import('./pages/candidate/CandidateSettingsPage'));
const CandidateInterviewInvitePage = lazyPage('CandidateInterviewInvitePage', () => import('./pages/candidate/CandidateInterviewInvitePage'));
const MockInterviewSetupPage = lazyPage('MockInterviewSetupPage', () => import('./pages/candidate/MockInterviewSetupPage'));
const MockInterviewHistoryPage = lazyPage('MockInterviewHistoryPage', () => import('./pages/candidate/MockInterviewHistoryPage'));
const CompanyDashboardPage = lazyPage('CompanyDashboardPage', () => import('./pages/company/CompanyDashboardPage'));
const CompanySettingsPage = lazyPage('CompanySettingsPage', () => import('./pages/company/CompanySettingsPage'));
const CompanyStaffPage = lazyPage('CompanyStaffPage', () => import('./pages/company/CompanyStaffPage'));
const CompanyJobFormPage = lazyPage('CompanyJobFormPage', () => import('./pages/company/CompanyJobFormPage'));
const CompanyJobsListPage = lazyPage('CompanyJobsListPage', () => import('./pages/company/CompanyJobsListPage'));
const CompanyApplicantsPage = lazyPage('CompanyApplicantsPage', () => import('./pages/company/CompanyApplicantsPage'));
const CompanyCandidateDetailPage = lazyPage('CompanyCandidateDetailPage', () => import('./pages/company/CompanyCandidateDetailPage'));
const CompanyFollowUpsPage = lazyPage('CompanyFollowUpsPage', () => import('./pages/company/CompanyFollowUpsPage'));

// hiddenWith: a page fed by another module's data, so it goes when that module is hidden.
const ProtectedRoute = ({ children, allowedRoles, module, hiddenWith, requiredLevel = 'view', publicFallback }) => {
  const token = localStorage.getItem('token');
  const user = readStoredUser();
  const { hasPermission, isModuleHidden, loading } = usePermissions();
  const { demoMode, loaded } = useDemoConfig();
  const { pathname, search } = useLocation();

  if (!token) {
    if (!loaded) return <PageLoading />;
    if (demoMode) return <Navigate to={`/demo?redirect=${encodeURIComponent(pathname + search)}`} replace />;
    return <Navigate to={publicFallback || '/login'} replace />;
  }

  if (loading) {
    return <PageLoading />;
  }

  const isCompanyPortalUser = COMPANY_ROLES.includes(user.role);
  const isInternalStaff = user.role && user.role !== 'candidate' && !isCompanyPortalUser;

  if (allowedRoles) {
    const isAllowed =
      allowedRoles.includes(user.role) ||
      (allowedRoles === INTERNAL_STAFF_ROLES && isInternalStaff) ||
      (allowedRoles.includes('staff') && user.role !== 'candidate');
    if (!isAllowed) {
      return <Navigate to={isCompanyPortalUser ? "/company" : (isInternalStaff ? "/admin" : "/")} replace />;
    }
  }

  if ((module && !hasPermission(module, requiredLevel)) || isModuleHidden(hiddenWith)) {
    return <Navigate to={isCompanyPortalUser ? "/company" : "/admin"} replace />;
  }

  return children;
};

const ADMIN_ROLES = ['hr_admin', 'super_admin'];
const MANAGER_ROLES = [...ADMIN_ROLES, 'recruitment_manager'];
const COMPANY_ROLES = ['spoc', 'company_hr', 'company_admin'];
const INTERNAL_STAFF_ROLES = [...MANAGER_ROLES, 'recruiter', 'employee', 'bdm', 'hiring_manager', 'company_onboarder'];
const STAFF_ROLES = [...INTERNAL_STAFF_ROLES, ...COMPANY_ROLES];

const RoleBasedDashboard = () => {
  const user = readStoredUser();
  if (COMPANY_ROLES.includes(user.role)) return <Navigate to="/company" replace />;
  if (user.role === 'candidate') return <CandidateDashboardPage />;
  return <AdminDashboardPage />;
};

const NotFound = () => (
  <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 p-6 text-center">
    <h1 className="text-2xl font-bold text-slate-900">Page not found</h1>
    <p className="text-sm text-slate-500">This address does not exist. The link may be old or mistyped.</p>
    <Link to="/" className="mt-2 px-4 py-2 rounded-lg bg-slate-900 text-white hover:text-white text-sm font-semibold">Go to the home page</Link>
  </div>
);

export default function AppShell() {
  const location = useLocation();
  const { token, user } = useSession();
  const [showNotifications, setShowNotifications] = useState(false);
  const { unreadTotal, recentNotifications, markAllAsRead } = useNotifications();

  // Entering a portal from a scrolled public page starts at the top.
  useEffect(() => { window.scrollTo(0, 0); }, []);

  const isCompany = ['spoc', 'company_hr', 'company_admin'].includes(user.role);
  const isStaff = Boolean(user.role && user.role !== 'candidate');
  const isCandidate = user.role === 'candidate';
  const isJobsPage = location.pathname === '/jobs' || location.pathname.startsWith('/jobs/');
  const dashboardPath = isCompany ? '/company' : (isStaff ? '/admin' : '/candidate/dashboard');


  const initials = (user.name || user.email || '?')
    .split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase();

  const navLink = (path) =>
    location.pathname === path || location.pathname.startsWith(path + '/')
      ? 'px-3 py-1.5 text-[0.83rem] rounded-lg font-semibold text-indigo-700 bg-indigo-50 transition-colors flex items-center gap-1.5'
      : 'px-3 py-1.5 text-[0.83rem] rounded-lg font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors flex items-center gap-1.5';

  // The portals wrap the topbar onto a second row on a phone (staff-portal.css);
  // other pages have one fixed row with no space for the company switchers.
  const isStaffOrCandidate = location.pathname.startsWith('/admin') ||
    location.pathname.startsWith('/candidate') ||
    location.pathname.startsWith('/mock-interview') ||
    location.pathname.startsWith('/company');
  const switcherClass = isStaffOrCandidate ? '' : 'hidden md:block';

  return (
    <div className={`app-shell${isStaffOrCandidate ? " staff-portal" : ""}`}>
      {/* ── Topbar ── */}
      <header className="fixed inset-x-0 top-0 z-50 h-16 bg-white/98 backdrop-blur-sm border-b border-slate-100 shadow-[0_1px_0_rgba(0,0,0,0.04)] flex items-center">
        <div className="w-full h-full px-5 flex items-center gap-3">

          {/* Brand */}
          <Link to="/" className="flex items-center shrink-0">
            <img src={AtsLogo} alt="Ats" className="h-8 w-auto object-contain select-none" />
          </Link>

          {/* Divider */}
          <div className="h-5 w-px bg-slate-200 shrink-0 mx-1" />

          {/* Top navigation */}
          <nav className="flex items-center gap-0.5">
            {isJobsPage ? (
              <Link to={dashboardPath} className={navLink(dashboardPath)}>
                <FontAwesomeIcon icon={faColumns} className="text-xs" />
                <span>Dashboard</span>
              </Link>
            ) : (
              <Link to="/jobs" className={navLink('/jobs')}>
                <FontAwesomeIcon icon={faBriefcase} className="text-xs" />
                <span>Jobs</span>
              </Link>
            )}

            {/* No space for these on a phone; the workspace navigation lists them too. */}
            {!isStaff && token && isCandidate && (
              <div className="hidden sm:flex items-center gap-0.5">
                <Link to="/candidate/dashboard" className={navLink('/candidate/dashboard')}>
                  <FontAwesomeIcon icon={faClipboardList} className="text-xs" />
                  <span>My Applications</span>
                </Link>
                <Link to="/mock-interview/setup" className={navLink('/mock-interview')}>
                  <FontAwesomeIcon icon={faMicrophone} className="text-xs" />
                  <span>Mock Interview</span>
                </Link>
              </div>
            )}
          </nav>

          <div className="flex-1" />

          {/* Right: auth */}
          {token ? (
            <div className="flex items-center gap-1.5">
              {/* Role badges (all assigned roles) */}
              {isStaff && (
                <div className="hidden md:flex items-center gap-1 flex-wrap">
                  {(() => {
                    let roles = [];
                    if (Array.isArray(user.roles) && user.roles.length > 0) {
                      roles = user.roles;
                    } else if (typeof user.roles === 'string' && user.roles.startsWith('[')) {
                      try { roles = JSON.parse(user.roles); } catch { roles = [user.role]; }
                    } else if (user.role) {
                      roles = [user.role];
                    }
                    const roleLabels = {
                      company_admin: 'Company Admin',
                      company_hr: 'Company HR',
                      spoc: 'SPOC',
                      super_admin: 'Super Admin',
                      hr_admin: 'HR Admin',
                      recruitment_manager: 'Recruitment Manager',
                      recruiter: 'Recruiter',
                      bdm: 'BDM',
                      hiring_manager: 'Hiring Manager',
                      company_onboarder: 'Company Onboarding Manager',
                      employee: 'Employee',
                      candidate: 'Candidate'
                    };
                    return roles.filter(Boolean).map(r => (
                      <span key={r} className="inline-flex items-center gap-1 text-[0.68rem] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-full uppercase tracking-tight">
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 shrink-0" />
                        {roleLabels[r] || r.replace(/_/g, ' ')}
                      </span>
                    ));
                  })()}
                </div>
              )}

              {/* Applicant role badge */}
              {isCandidate && (location.pathname.startsWith('/candidate') || location.pathname.startsWith('/mock-interview')) && (
                <div className="hidden sm:flex items-center">
                  <span className="inline-flex items-center gap-1.5 text-[0.68rem] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-full uppercase tracking-tight">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                    Applicant
                  </span>
                </div>
              )}

              {/* Notification bell (Staff and Company only - never show internal candidate discussions to candidates) */}
              {!isCandidate && !location.pathname.startsWith('/candidate') && !location.pathname.startsWith('/mock-interview') && (
                <div className="relative">
                  <button
                    onClick={() => setShowNotifications(prev => !prev)}
                    className={`relative w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                      showNotifications ? 'bg-indigo-50 text-indigo-600' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-100'
                    }`}
                    title="Candidate Messages Notifications"
                    aria-label="View notifications"
                  >
                    <FontAwesomeIcon icon={faBell} className="text-sm" />
                    {unreadTotal > 0 && (
                      <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] font-extrabold rounded-full min-w-[17px] h-[17px] px-1 flex items-center justify-center ring-2 ring-white shadow-sm">
                        {unreadTotal > 9 ? '9+' : unreadTotal}
                      </span>
                    )}
                  </button>

                  {showNotifications && (
                    <NotificationDropdown
                      notifications={recentNotifications}
                      unreadTotal={unreadTotal}
                      onMarkAllRead={markAllAsRead}
                      onClose={() => setShowNotifications(false)}
                    />
                  )}
                </div>
              )}

              {/* Assigned Companies Dropdown (Internal Staff Portal Only) */}
              {!['spoc', 'company_hr', 'company_admin', 'candidate'].includes(user?.role) && !location.pathname.startsWith('/candidate') && (
                <div className={switcherClass}><StaffAssignedCompaniesDropdown user={user} /></div>
              )}

              {/* Active Group Dropdown Switcher (Company Portal Only) */}
              {['spoc', 'company_hr', 'company_admin'].includes(user?.role) && !location.pathname.startsWith('/candidate') && (
                <div className={switcherClass}><GroupSwitcherDropdown user={user} /></div>
              )}

              {/* User info */}
              <div className="flex items-center gap-2 pl-2 ml-1 border-l border-slate-200">
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white text-xs font-bold select-none shadow-sm ring-2 ring-white">
                  {initials}
                </div>
                <span className="hidden md:block text-[0.83rem] font-semibold text-slate-700 max-w-[140px] truncate">
                  {user.name || user.email}
                </span>
              </div>

              {/* Logout */}
              <button
                onClick={() => { localStorage.clear(); window.location.href = '/jobs'; }}
                aria-label="Logout"
                className="flex items-center gap-1.5 px-2.5 py-1.5 text-[0.8rem] font-medium text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors ml-1"
              >
                <FontAwesomeIcon icon={faRightFromBracket} className="text-xs" />
                <span className="hidden sm:block">Logout</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="hidden sm:block px-3 py-1.5 text-[0.83rem] font-medium whitespace-nowrap text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
              >
                Sign in
              </Link>
              <Link
                to="/register"
                className="px-4 py-2 text-[0.83rem] font-bold whitespace-nowrap text-white bg-gradient-to-br from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 rounded-xl transition-all shadow-[0_3px_8px_rgba(99,102,241,0.35)] hover:-translate-y-px"
              >
                Get started
              </Link>
            </div>
          )}
        </div>
      </header>

      {/* ── Content (below fixed topbar) ── */}
      <main className="app-content">
        <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/interview/take/:accessKey" element={<InterviewLandingPage />} />

          {/* CANDIDATE: Apply & Dashboard */}
          <Route path="/jobs/:id/apply" element={<ProtectedRoute><ApplicationFormPage /></ProtectedRoute>} />
          <Route path="/candidate/dashboard" element={<ProtectedRoute><CandidateDashboardPage /></ProtectedRoute>} />
          <Route path="/candidate/applications" element={<ProtectedRoute><CandidateApplicationsPage /></ProtectedRoute>} />
          <Route path="/candidate/application/:id" element={<ProtectedRoute><CandidateApplicationDetailPage /></ProtectedRoute>} />
          <Route path="/candidate/tasks" element={<ProtectedRoute><CandidateTasksPage /></ProtectedRoute>} />
          <Route path="/candidate/settings" element={<ProtectedRoute><CandidateSettingsPage /></ProtectedRoute>} />
          <Route path="/candidate/profile" element={<ProtectedRoute><CandidateSettingsPage /></ProtectedRoute>} />
          <Route path="/candidate/interview-invite/:id" element={<ProtectedRoute><CandidateInterviewInvitePage /></ProtectedRoute>} />

          {/* MOCK INTERVIEW */}
          <Route path="/mock-interview/setup"   element={<ProtectedRoute><MockInterviewSetupPage /></ProtectedRoute>} />
          <Route path="/mock-interview/history" element={<ProtectedRoute><MockInterviewHistoryPage /></ProtectedRoute>} />

          {/* COMPANY PORTAL ROUTES */}
          <Route path="/company" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyDashboardPage /></ProtectedRoute>} />
          <Route path="/company/jobs" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyJobsListPage /></ProtectedRoute>} />
          <Route path="/company/jobs/new" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyJobFormPage /></ProtectedRoute>} />
          <Route path="/company/jobs/:id/edit" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyJobFormPage /></ProtectedRoute>} />
          <Route path="/company/jobs/:id/recommendations" element={<ProtectedRoute allowedRoles={COMPANY_ROLES} hiddenWith="client_pool"><JobRecommendationsPage /></ProtectedRoute>} />
          <Route path="/company/jobs/:id/rubric" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><ScreeningRubricPage /></ProtectedRoute>} />
          <Route path="/company/applicants" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyApplicantsPage /></ProtectedRoute>} />
          <Route path="/company/volume-hiring" element={<ProtectedRoute allowedRoles={COMPANY_ROLES} module="volume_hiring"><VolumeHiringPage /></ProtectedRoute>} />
          <Route path="/company/candidate/:id" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyCandidateDetailPage /></ProtectedRoute>} />
          <Route path="/company/follow-ups" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyFollowUpsPage /></ProtectedRoute>} />
          <Route path="/company/staff" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanyStaffPage /></ProtectedRoute>} />
          <Route path="/company/settings" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanySettingsPage /></ProtectedRoute>} />

          {/* ADMIN / INTERNAL STAFF PORTAL */}
          <Route path="/admin" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES}><RoleBasedDashboard /></ProtectedRoute>} />
          <Route path="/admin/client-pool" element={<ProtectedRoute allowedRoles={STAFF_ROLES} module="client_pool"><ClientPoolPage /></ProtectedRoute>} />
          <Route path="/admin/opportunity-pool" element={<ProtectedRoute allowedRoles={STAFF_ROLES} module="opportunity_pool"><OpportunityPoolPage /></ProtectedRoute>} />
          <Route path="/admin/opportunity-pool/market-insights" element={<Navigate to="/admin/opportunity-pool?tab=insights" replace />} />
          <Route path="/admin/opportunity-pool/insights" element={<Navigate to="/admin/opportunity-pool?tab=insights" replace />} />
          <Route path="/admin/opportunity-pool/:id/recommendations" element={<ProtectedRoute allowedRoles={STAFF_ROLES} module="opportunity_pool"><JobRecommendationsPage /></ProtectedRoute>} />
          <Route path="/admin/my-reviews" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'employee', 'recruiter', ...COMPANY_ROLES]}><MyReviewsPage /></ProtectedRoute>} />
          {/* The review queue is the Review Queue tab of My Reviews; this keeps old links and bookmarks working. */}
          <Route path="/admin/review-queue" element={<Navigate to="/admin/my-reviews?tab=queue" replace />} />
          <Route path="/admin/jobs" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES}><JobsListPage /></ProtectedRoute>} />
          <Route path="/admin/jobs/new" element={<ProtectedRoute allowedRoles={MANAGER_ROLES}><JobFormPage /></ProtectedRoute>} />
          <Route path="/admin/jobs/:id/edit" element={<ProtectedRoute allowedRoles={MANAGER_ROLES}><JobFormPage /></ProtectedRoute>} />
          <Route path="/admin/jobs/:id/recommendations" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} hiddenWith="client_pool"><JobRecommendationsPage /></ProtectedRoute>} />
          <Route path="/admin/jobs/:id/rubric" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'recruiter']}><ScreeningRubricPage /></ProtectedRoute>} />
          <Route path="/admin/applicants" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'recruiter']}><ApplicantsPage /></ProtectedRoute>} />
          <Route path="/admin/candidate/:id" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'employee', 'recruiter']}><CandidateDetailPage /></ProtectedRoute>} />
          <Route path="/admin/candidate-profile/:userId" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'recruiter']}><CandidateProfilePage /></ProtectedRoute>} />
          <Route path="/admin/interviews" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'recruiter']}><InterviewManagementPage /></ProtectedRoute>} />
          <Route path="/admin/upload" element={<ProtectedRoute allowedRoles={[...MANAGER_ROLES, 'recruiter']}><UploadResumesPage /></ProtectedRoute>} />
          <Route path="/admin/bulk-upload" element={<Navigate to="/admin/upload?mode=bulk" replace />} />
          <Route path="/admin/settings" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES}><AdminSettingsPage /></ProtectedRoute>} />
          <Route path="/admin/ai-usage" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="ai_usage"><AiUsagePage /></ProtectedRoute>} />
          <Route path="/admin/staff" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="staff_management"><StaffManagementPage /></ProtectedRoute>} />
          <Route path="/admin/roles" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="roles_permissions"><RolesPermissionsPage /></ProtectedRoute>} />
          <Route path="/admin/company-staff" element={<ProtectedRoute allowedRoles={COMPANY_ROLES} module="staff_management"><CompanyStaffPage /></ProtectedRoute>} />
          <Route path="/admin/company-settings" element={<ProtectedRoute allowedRoles={COMPANY_ROLES}><CompanySettingsPage /></ProtectedRoute>} />
          <Route path="/admin/follow-ups" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="follow_ups"><FollowUpsPage /></ProtectedRoute>} />
          <Route path="/admin/companies" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="companies"><CompanyListPage /></ProtectedRoute>} />
          <Route path="/admin/companies/new" element={<ProtectedRoute allowedRoles={['super_admin', 'company_onboarder']}><CompanyFormPage /></ProtectedRoute>} />
          <Route path="/admin/companies/:id" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="companies"><CompanyDetailPage /></ProtectedRoute>} />
          <Route path="/admin/companies/:id/edit" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="companies" requiredLevel="edit"><CompanyFormPage /></ProtectedRoute>} />
          <Route path="/admin/work-orders" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="work_orders"><WorkOrdersPage /></ProtectedRoute>} />
          <Route path="/admin/applications/:id/work-order" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="work_orders" requiredLevel="edit"><WorkOrderFormPage /></ProtectedRoute>} />
          <Route path="/admin/volume-hiring" element={<ProtectedRoute allowedRoles={STAFF_ROLES} module="volume_hiring"><VolumeHiringPage /></ProtectedRoute>} />
          <Route path="/admin/applications/:id/client-feedback" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="client_tracker"><ClientFeedbackPage /></ProtectedRoute>} />
          <Route path="/admin/client-tracker" element={<ProtectedRoute allowedRoles={INTERNAL_STAFF_ROLES} module="client_tracker"><ClientTrackerPage /></ProtectedRoute>} />

          {/* EXISTING: Interview Flow */}
          <Route path="/new" element={<ProtectedRoute><NewInterviewPage /></ProtectedRoute>} />
          <Route path="/mcq/:interviewId" element={<ProtectedRoute><MCQInterviewPage /></ProtectedRoute>} />
          <Route path="/chat/:interviewId" element={<ProtectedRoute><ChatInterviewPage /></ProtectedRoute>} />
          <Route path="/record/:interviewId" element={<ProtectedRoute><VideoRecordingPage /></ProtectedRoute>} />
          <Route path="/report/:interviewId" element={<ProtectedRoute><ReportPage /></ProtectedRoute>} />
          <Route path="/history" element={<ProtectedRoute><InterviewHistoryPage /></ProtectedRoute>} />
          <Route path="/recruiter/assign" element={<ProtectedRoute><AssignInterviewPage /></ProtectedRoute>} />

          <Route path="*" element={<NotFound />} />
        </Routes>
        </Suspense>
      </main>
    </div>
  );
}
