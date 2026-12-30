import { Suspense, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
// Stylesheets first, in this order: these files share class, keyframe and :root
// names, and the last one wins. Left to the pages, the order would depend on
// which page is opened first.
import './components/Loader.css';
import './components/WarningOverlay.css';
import './components/demo/demo.css';
import './marketing/marketing.css';
import './components/ats/ats-components.css';
import './App.css';
import { PermissionProvider } from './context/PermissionContext';
import { NotificationProvider } from './context/NotificationContext';
import { ToastProvider } from './components/ToastProvider';
import DemoBanner from './components/demo/DemoBanner';
import DemoGate from './components/demo/DemoGate';
import { MarketingLayout } from './marketing/MarketingComponents';
import lazyPage from './routing/lazyPage';
import PageLoading, { PagePendingBar } from './routing/PageLoading';
import pageTitle from './routing/pageTitles';

// Everything behind the topbar (staff, candidate and company portals) starts in AppShell.
const AppShell = lazyPage('AppShell', () => import('./AppShell'));

const marketingPages = () => import('./marketing/MarketingPages');
const AboutPage = lazyPage('AboutPage', marketingPages);
const AIInterviewsPage = lazyPage('AIInterviewsPage', marketingPages);
const ATSPage = lazyPage('ATSPage', marketingPages);
const HomePage = lazyPage('HomePage', marketingPages);
const LegalPage = lazyPage('LegalPage', marketingPages);
const ProductPage = lazyPage('ProductPage', marketingPages);
const SolutionsPage = lazyPage('SolutionsPage', marketingPages);
const StaffingPage = lazyPage('StaffingPage', marketingPages);

const LoginPage = lazyPage('LoginPage', () => import('./pages/LoginPage'));
const ForgotPasswordPage = lazyPage('ForgotPasswordPage', () => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazyPage('ResetPasswordPage', () => import('./pages/ResetPasswordPage'));
const StaffLoginPage = lazyPage('StaffLoginPage', () => import('./pages/StaffLoginPage'));
const RegisterPage = lazyPage('RegisterPage', () => import('./pages/RegisterPage'));
const JobsListingPage = lazyPage('JobsListingPage', () => import('./pages/candidate/JobsListingPage'));
const JobDetailPage = lazyPage('JobDetailPage', () => import('./pages/candidate/JobDetailPage'));
const VideoRoomPage = lazyPage('VideoRoomPage', () => import('./pages/VideoRoomPage'));
const CompanyAccessCodePage = lazyPage('CompanyAccessCodePage', () => import('./pages/CompanyAccessCodePage'));
const CompanySpocLoginPage = lazyPage('CompanySpocLoginPage', () => import('./pages/CompanySpocLoginPage'));

// MarketingLayout reads the page's elements when it mounts (scroll reveal), so it
// has to mount together with the page. The fallback shows the same bar and footer.
const marketing = (page) => (
  <Suspense fallback={<MarketingLayout><PageLoading /></MarketingLayout>}>
    <MarketingLayout>{page}</MarketingLayout>
  </Suspense>
);

function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => { document.title = pageTitle(pathname); }, [pathname]);
  return null;
}

function App() {
  return (
    <Router>
      <ToastProvider>
        <NotificationProvider>
          <PermissionProvider>
            <PageTitle />
            <PagePendingBar />
            <DemoBanner />
            <Routes>
              {/* Full-screen — no topbar/shell */}
              <Route path="/video-room/:roomCode" element={<Suspense fallback={<PageLoading />}><VideoRoomPage /></Suspense>} />
              <Route path="/" element={marketing(<HomePage />)} />
              <Route path="/product" element={marketing(<ProductPage />)} />
              <Route path="/ats" element={marketing(<ATSPage />)} />
              <Route path="/ai-interviews" element={marketing(<AIInterviewsPage />)} />
              <Route path="/staffing" element={marketing(<StaffingPage />)} />
              <Route path="/solutions" element={marketing(<SolutionsPage />)} />
              <Route path="/about" element={marketing(<AboutPage />)} />
              <Route path="/contact" element={<Navigate to="/about" replace />} />
              <Route path="/careers" element={<Navigate to="/jobs" replace />} />
              <Route path="/jobs" element={marketing(<JobsListingPage />)} />
              <Route path="/jobs/:id" element={marketing(<JobDetailPage />)} />
              <Route path="/privacy" element={marketing(<LegalPage type="privacy" />)} />
              <Route path="/terms" element={marketing(<LegalPage type="terms" />)} />
              <Route path="/login" element={marketing(<DemoGate><LoginPage /></DemoGate>)} />
              <Route path="/demo" element={marketing(<DemoGate><Navigate to="/login" replace /></DemoGate>)} />
              <Route path="/forgotpassword" element={marketing(<ForgotPasswordPage />)} />
              <Route path="/forgot-password" element={marketing(<ForgotPasswordPage />)} />
              <Route path="/reset-password" element={marketing(<ResetPasswordPage />)} />
              <Route path="/staff-login" element={marketing(<DemoGate><StaffLoginPage /></DemoGate>)} />
              <Route path="/company-login" element={marketing(<CompanyAccessCodePage />)} />
              <Route path="/company-login/:accessCode" element={marketing(<CompanySpocLoginPage />)} />
              <Route path="/register" element={marketing(<RegisterPage />)} />
              <Route path="/signup" element={<Navigate to="/register" replace />} />
              {/* Everything else gets the app shell */}
              <Route path="*" element={<Suspense fallback={<PageLoading />}><AppShell /></Suspense>} />
            </Routes>
          </PermissionProvider>
        </NotificationProvider>
      </ToastProvider>
    </Router>
  );
}

export default App;

