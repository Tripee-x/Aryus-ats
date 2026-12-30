/* eslint-disable react-refresh/only-export-components */
import { createElement, useEffect, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  ArrowRight, BarChart3, BriefcaseBusiness, Check, ChevronDown, CircleCheck,
  FileSearch, LayoutDashboard, LogOut, Menu, MessageSquareText, Mic2, MousePointer2, ShieldCheck,
  Sparkles, UsersRound, Video, X, Zap
} from 'lucide-react';
import AtsLogo from '../assets/ats-logo.svg';
import useDemoConfig from '../hooks/useDemoConfig';
import useSession from '../hooks/useSession';
import HeroPlatformScreenshot from '../assets/marketing/hero-platform-overview.webp';
import './marketing.css';

export const productNav = [
  { to: '/product', label: 'Platform overview', icon: LayoutDashboard },
  { to: '/ats', label: 'AI resume screening', icon: FileSearch },
  { to: '/ai-interviews', label: 'AI interviews', icon: Video },
  { to: '/staffing', label: 'Staffing operations', icon: UsersRound },
];

export function Brand({ light = false }) {
  return (
    <Link to="/" className={`mk-brand ${light ? 'mk-brand--light' : ''}`} aria-label="Ats home">
      <img src={AtsLogo} alt="Ats" />
    </Link>
  );
}

export function MarketingButton({ to, children, variant = 'primary', className = '' }) {
  return <Link className={`mk-button mk-button--${variant} ${className}`} to={to}>{children}</Link>;
}

// The demo is the main thing to do here when there is one; otherwise, an account.
export function PrimaryCta({ variant = 'primary', size = 17 }) {
  const { demoMode } = useDemoConfig();
  return demoMode
    ? <MarketingButton to="/demo" variant={variant}>Try the demo <ArrowRight size={size}/></MarketingButton>
    : <MarketingButton to="/register" variant={variant}>Create an account <ArrowRight size={size}/></MarketingButton>;
}

export function MarketingNavbar() {
  const [open, setOpen] = useState(false);
  const [productOpen, setProductOpen] = useState(false);
  const { token, user } = useSession();

  const handleLogout = () => {
    localStorage.clear();
    window.dispatchEvent(new Event('auth-change'));
    window.location.href = '/jobs';
  };

  const dashboardPath = ['spoc', 'company_hr', 'company_admin'].includes(user?.role)
    ? '/company'
    : user?.role && user.role !== 'candidate'
      ? '/admin'
      : '/candidate/dashboard';

  const initials = (user?.name || user?.email || '?')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map(n => n[0])
    .join('')
    .toUpperCase() || 'U';

  const roleLabelMap = {
    candidate: 'Candidate',
    spoc: 'SPOC',
    company_hr: 'Company HR',
    company_admin: 'Company Admin',
    super_admin: 'Super Admin',
    hr_admin: 'HR Admin',
    recruitment_manager: 'Manager',
    recruiter: 'Recruiter',
    employee: 'Employee',
    bdm: 'BDM',
    hiring_manager: 'Hiring Mgr',
    company_onboarder: 'Onboarder',
  };

  const roleDisplay = roleLabelMap[user?.role] || (user?.role ? user.role.replace(/_/g, ' ') : 'Candidate');
  const isLoggedIn = Boolean(token && (user?.name || user?.email || user?.role || token));

  return (
    <header className="mk-nav-wrap">
      <nav className="mk-nav" aria-label="Main navigation">
        <Brand />
        <div className="mk-nav-links">
          <div className="mk-nav-product">
            <button type="button" onClick={() => setProductOpen(!productOpen)} aria-expanded={productOpen}>
              Product <ChevronDown size={15} />
            </button>
            <div className={`mk-dropdown ${productOpen ? 'is-open' : ''}`}>
              {productNav.map(({ to, label, icon: Icon }) => (
                <Link key={to} to={to} onClick={() => setProductOpen(false)}>{createElement(Icon, { size: 18 })}<span>{label}</span><ArrowRight size={14} /></Link>
              ))}
            </div>
          </div>
          <NavLink to="/ai-interviews">AI Interviews</NavLink>
          <NavLink to="/ats">ATS</NavLink>
          <NavLink to="/staffing">Staffing</NavLink>
          <NavLink to="/solutions">Solutions</NavLink>
          <NavLink to="/careers">Careers</NavLink>
        </div>
        <div className="mk-nav-actions">
          {isLoggedIn ? (
            <div className="mk-user-nav">
              <Link
                to={dashboardPath}
                className="mk-user-profile-badge"
                title={`Signed in as ${user.name || user.email || 'User'} - View dashboard`}
              >
                <div className="mk-user-avatar">
                  {initials}
                </div>
                <div className="mk-user-meta">
                  <span className="mk-user-name">{user.name || user.email || 'User'}</span>
                  {roleDisplay && <span className="mk-user-role">{roleDisplay}</span>}
                </div>
              </Link>
              <button
                onClick={handleLogout}
                className="mk-logout-btn"
                title="Sign out"
                type="button"
              >
                <LogOut size={14} />
                <span className="mk-logout-text">Logout</span>
              </button>
            </div>
          ) : (
            <>
              <Link to="/login" className="mk-login">Login</Link>
              <PrimaryCta size={16} />
            </>
          )}
        </div>
        <button className="mk-menu-button" onClick={() => setOpen(!open)} aria-label="Toggle navigation" aria-expanded={open}>
          {open ? <X /> : <Menu />}
        </button>
      </nav>
      <div className={`mk-mobile-menu ${open ? 'is-open' : ''}`} onClick={() => setOpen(false)}>
        {isLoggedIn && (
          <Link
            to={dashboardPath}
            onClick={() => setOpen(false)}
            className="mk-mobile-user-card"
          >
            <div className="mk-user-avatar">{initials}</div>
            <div className="mk-user-meta">
              <span className="mk-user-name">{user.name || user.email || 'User'}</span>
              {roleDisplay && <span className="mk-user-role">{roleDisplay}</span>}
            </div>
          </Link>
        )}
        {productNav.map(({ to, label }) => <Link key={to} to={to}>{label}</Link>)}
        <Link to="/solutions">Solutions</Link><Link to="/careers">Careers</Link>
        <Link to="/about">About</Link>
        {isLoggedIn ? (
          <>
            <button onClick={handleLogout} className="mk-mobile-logout-btn" type="button">
              <LogOut size={16} /> Logout
            </button>
          </>
        ) : (
          <>
            <Link to="/login">Login</Link>
            <PrimaryCta size={16} />
          </>
        )}
      </div>
    </header>
  );
}

export function MarketingFooter() {
  const groups = [
    ['Product', [['Applicant Tracking', '/product'], ['AI Resume Screening', '/ats'], ['AI Interviews', '/ai-interviews'], ['Hiring Pipeline', '/product'], ['Staffing', '/staffing']]],
    ['Solutions', [['Internal HR teams', '/solutions'], ['Staffing agencies', '/solutions'], ['Recruitment teams', '/solutions'], ['High-volume hiring', '/solutions']]],
    ['Project', [['About', '/about'], ['Careers', '/careers'], ['Candidate login', '/login'], ['Staff login', '/staff-login']]],
    ['Legal', [['Privacy', '/privacy'], ['Terms', '/terms']]],
  ];
  return (
    <footer className="mk-footer">
      <div className="mk-footer-inner">
        <div className="mk-footer-brand"><Brand light /><p>One platform for screening, interviews and staffing operations.</p></div>
        {groups.map(([title, links]) => <div className="mk-footer-col" key={title}><h3>{title}</h3>{links.map(([label, to]) => <Link key={label} to={to}>{label}</Link>)}</div>)}
      </div>
      <div className="mk-footer-bottom"><span>© {new Date().getFullYear()} Ats</span><span>A personal project, not a commercial service.</span></div>
    </footer>
  );
}

export function MarketingLayout({ children }) {
  const location = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const nav = document.querySelector('.mk-nav-wrap');
    const handleScroll = () => nav?.classList.toggle('is-scrolled', window.scrollY > 24);
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });

    const revealTargets = document.querySelectorAll('[data-reveal], .mk-section > .mk-heading, .mk-section > div > .mk-heading, .mk-feature-card, .mk-role-grid article, .mk-solution-grid article');
    revealTargets.forEach((element, index) => {
      element.classList.add('mk-reveal');
      element.style.setProperty('--mk-delay', `${Math.min(index % 4, 3) * 70}ms`);
    });
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -7% 0px' });
    revealTargets.forEach((element) => observer.observe(element));

    return () => {
      window.removeEventListener('scroll', handleScroll);
      observer.disconnect();
    };
  }, [location.pathname]);
  return <div className="marketing-site"><MarketingNavbar /><main>{children}</main><MarketingFooter /></div>;
}

export function SectionHeading({ eyebrow, title, copy, align = 'left', inverse = false }) {
  return <div className={`mk-heading mk-heading--${align} ${inverse ? 'mk-heading--inverse' : ''}`}>
    {eyebrow && <span className="mk-eyebrow">{eyebrow}</span>}<h2>{title}</h2>{copy && <p>{copy}</p>}
  </div>;
}

export function CheckList({ items }) {
  return <ul className="mk-check-list">{items.map(item => <li key={item}><CircleCheck size={18} />{item}</li>)}</ul>;
}

export function CTASection() {
  return <section className="mk-cta-section"><div className="mk-cta-orb" /><div className="mk-cta-content">
    <span className="mk-eyebrow">See Ats in action</span><h2>Ready to make hiring simpler?</h2>
    <p>Bring screening, interviews, and staffing operations together in one clear workflow.</p>
    <div className="mk-button-row"><PrimaryCta variant="light" /><MarketingButton to="/login" variant="ghost-light">Login</MarketingButton><Link className="mk-text-link-light" to="/jobs">View open jobs</Link></div>
  </div></section>;
}

// Everything shown in a frame is fictional, and says so. A drawn preview is an illustration;
// a screenshot is the real app with the demo data.
export function BrowserFrame({ children, label = 'Ats', sample = 'Illustration · sample data' }) {
  return <div className="mk-browser"><div className="mk-browser-bar"><div className="mk-dots"><i /><i /><i /></div><span>{label}</span><em className="mk-sample">{sample}</em></div>{children}</div>;
}

// The screenshots are all 3200x2000; the size attributes keep the page from shifting while they load.
export function Screenshot({ src, alt, eager = false }) {
  return <img className="mk-real-screenshot" src={src} alt={alt} width="3200" height="2000" loading={eager ? 'eager' : 'lazy'} decoding="async" />;
}

export function HeroProductPreview() {
  return <div className="mk-hero-preview">
    <BrowserFrame label="Hiring workspace" sample="Demo data">
      <div className="mk-hero-product-screen">
        <Screenshot eager src={HeroPlatformScreenshot} alt="Ats staff dashboard with fictional demo data: hiring counts, a candidate pipeline chart and a status breakdown" />
        <div className="mk-dashboard-sheen" aria-hidden="true" />
        <i className="mk-dashboard-focus mk-dashboard-focus--one" aria-hidden="true" />
        <i className="mk-dashboard-focus mk-dashboard-focus--two" aria-hidden="true" />
        <i className="mk-dashboard-focus mk-dashboard-focus--three" aria-hidden="true" />
        <span className="mk-dashboard-cursor" aria-hidden="true"><MousePointer2 size={18} fill="currentColor" /></span>
      </div>
    </BrowserFrame>
  </div>;
}

export function ATSPreview() {
  return <BrowserFrame label="Candidate intelligence"><div className="mk-ats-preview">
    <div className="mk-candidate-head"><span className="mk-avatar-lg">RS</span><div><h4>Rahul Sharma</h4><p>Senior React Developer · Bengaluru</p></div><span className="mk-match-pill">Strong match</span></div>
    <div className="mk-ats-grid"><div className="mk-score-panel"><div className="mk-big-ring"><span>92</span></div><b>out of 100</b><small>Based on skills, experience and role fit</small></div>
      <div className="mk-skill-panel"><h5>Skills matched <span>8 of 10</span></h5><div className="mk-tags"><span>React</span><span>TypeScript</span><span>Node.js</span><span>PostgreSQL</span></div><h5 className="mk-gap-title">Skills to explore</h5><div className="mk-tags mk-tags--gap"><span>AWS</span><span>GraphQL</span></div></div>
    </div><div className="mk-explain-row"><Sparkles size={18}/><p><b>Why Rahul matches</b><br/>5 years of relevant product experience with strong alignment across the core JavaScript stack.</p></div>
  </div></BrowserFrame>;
}

export function InterviewReportPreview() {
  const scores = [['MCQ round', 90], ['Chat round', 82], ['Video round', 86]];
  return <BrowserFrame label="AI interview report"><div className="mk-report-preview">
    <div className="mk-report-head"><div><span className="mk-report-icon"><Mic2 size={20}/></span><span><small>Interview report</small><h4>Frontend engineering assessment</h4></span></div><span className="mk-strong-tag">Ready for review</span></div>
    <div className="mk-report-body"><div className="mk-overall"><div className="mk-big-ring"><span>86</span></div><h5>Overall, out of 100</h5><p>Clear, structured answers with strong technical depth.</p></div><div className="mk-score-bars">{scores.map(([label, score]) => <div key={label}><span><b>{label}</b><em>{score}/100</em></span><i><u style={{width: `${score}%`}} /></i></div>)}</div></div>
    <div className="mk-report-summary"><Sparkles size={17}/><span><b>AI summary</b><small>Demonstrates strong React fundamentals and explains trade-offs thoughtfully.</small></span></div>
  </div></BrowserFrame>;
}

export function PipelinePreview() {
  const stages = [
    {
      name: 'Applied',
      count: '2',
      candidates: [
        { initials: 'AK', name: 'Aarav Kumar', role: 'Senior React Dev', score: '92', tag: 'Resume match' },
        { initials: 'SM', name: 'Sara Malik', role: 'Full Stack Dev', score: '88', tag: 'Screened' },
      ],
    },
    {
      name: 'AI interview',
      count: '1',
      candidates: [
        { initials: 'AM', name: 'Aisha Mehta', role: 'Frontend Lead', score: '94', tag: 'Interview done' },
      ],
    },
    {
      name: 'Client review',
      count: '1',
      candidates: [
        { initials: 'JD', name: 'John D’Souza', role: 'React Engineer', score: '91', tag: 'Feedback ready' },
      ],
    },
  ];

  return (
    <BrowserFrame label="Candidate pipeline">
      <div className="mk-pipeline-card-preview">
        <div className="mk-pipeline-card-header">
          <div>
            <h4>Senior React Developer</h4>
            <p>4 candidates · 3 stages</p>
          </div>
        </div>
        <div className="mk-pipeline-card-cols">
          {stages.map((stage) => (
            <div className="mk-pipeline-card-col" key={stage.name}>
              <div className="mk-pipeline-card-col-head">
                <b>{stage.name}</b>
                <span>{stage.count}</span>
              </div>
              <div className="mk-pipeline-card-list">
                {stage.candidates.map((c) => (
                  <div className="mk-pipeline-item" key={c.name}>
                    <div className="mk-pipeline-item-top">
                      <i>{c.initials}</i>
                      <div>
                        <b>{c.name}</b>
                        <small>{c.role}</small>
                      </div>
                      <em>{c.score}</em>
                    </div>
                    <div className="mk-pipeline-item-foot">
                      <span>{c.tag}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="mk-pipeline-card-footer">
          <span><Sparkles size={13} /> Every stage handoff, review note, and score is recorded</span>
        </div>
      </div>
    </BrowserFrame>
  );
}

export function MetricPreview() {
  return <BrowserFrame label="Hiring analytics"><div className="mk-analytics">
    <div className="mk-analytics-metrics">{[['Open jobs','6'],['Applicants','40'],['Interviews done','14'],['Hired','3']].map(([a,b]) => <div key={a}><small>{a}</small><b>{b}</b></div>)}</div>
    <div className="mk-chart-grid"><div className="mk-funnel"><span><b>Interview funnel</b><small>All jobs</small></span>{[['Assigned',18],['Completed',14],['Shortlisted',7],['Hired',3]].map(([x,n]) => <div key={x}><label>{x}<em>{n}</em></label><i style={{width:`${n/18*100}%`}} /></div>)}</div><div className="mk-funnel"><span><b>Applications by client</b><small>All jobs</small></span>{[['Client A',17],['Client B',12],['Client C',7],['Client D',4]].map(([x,n]) => <div key={x}><label>{x}<em>{n}</em></label><i style={{width:`${n/17*100}%`}} /></div>)}</div></div>
  </div></BrowserFrame>;
}

export function FeatureCard({ icon = Zap, title, copy, children }) { return <article className="mk-feature-card"><span className="mk-feature-icon">{createElement(icon, { size: 22 })}</span><h3>{title}</h3><p>{copy}</p>{children}</article>; }

export const interviewTypes = [
  { icon: BarChart3, title: 'MCQ', copy: 'Multiple-choice questions for the role, with the number set per job.' },
  { icon: MessageSquareText, title: 'AI Chat', copy: 'One question at a time, based on the job description and the resume.' },
  { icon: Video, title: 'AI Video', copy: 'Spoken answers recorded in the browser, transcribed and evaluated.' },
  { icon: Mic2, title: 'AI Phone', copy: 'A screening call that a recruiter approves before it is placed.' },
];

export function PageHero({ eyebrow, title, copy, children, compact = false }) {
  return <section className={`mk-page-hero ${compact ? 'mk-page-hero--compact' : ''}`}><div className="mk-page-hero-copy"><span className="mk-eyebrow">{eyebrow}</span><h1>{title}</h1><p>{copy}</p><div className="mk-button-row"><PrimaryCta/><MarketingButton to="/product" variant="secondary">Explore the platform</MarketingButton></div></div>{children && <div className="mk-page-hero-visual">{children}</div>}</section>;
}

export function IntegrityCard() { return <div className="mk-integrity-card"><div><span><ShieldCheck size={22}/></span><small>Integrity warnings · sample data</small><b>2 recorded</b></div><div className="mk-integrity-score"><strong>1</strong><small>Left full screen</small></div><div className="mk-integrity-score"><strong>1</strong><small>Looked away</small></div><div className="mk-signal-list"><span><Check size={15}/> Face in frame</span><span><Check size={15}/> One person in frame</span><span><Check size={15}/> Assessment completed</span></div></div>; }

export function MiniJourney() {
  const items = [['01','Create job'],['02','Screen'],['03','Interview'],['04','Review'],['05','Submit'],['06','Close']];
  return <div className="mk-mini-journey">{items.map(([n,label])=><div key={label}><span>{n}</span><b>{label}</b></div>)}</div>;
}

export { BriefcaseBusiness, FileSearch, ShieldCheck, Sparkles, UsersRound, Video, BarChart3, MessageSquareText, Mic2, Zap };
