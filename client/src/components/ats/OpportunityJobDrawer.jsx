import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    X, MapPin, Building2, Briefcase, Calendar, Users,
    Award, ExternalLink, GraduationCap, IndianRupee, Clock,
    CheckCircle2, Sparkles, Star, ArrowUpRight
} from 'lucide-react';
import '../../pages/admin/OpportunityPoolPage.css';

export default function OpportunityJobDrawer({ job, onClose, canEdit = true }) {
    const navigate = useNavigate();

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [onClose]);

    if (!job) return null;

    return (
        <div className="opp-drawer-overlay" onClick={onClose} role="dialog" aria-modal="true">
            <aside className="opp-drawer" onClick={(e) => e.stopPropagation()}>
                {/* Drawer Header */}
                <header className="opp-drawer-header">
                    <div className="opp-drawer-header-content">
                        <div className="opp-drawer-badges">
                            <span className="opp-source-badge">{job.source?.toUpperCase() || 'EXTERNAL'}</span>
                            {job.department && <span className="opp-dept-badge">{job.department}</span>}
                            {job.roleCategory && <span className="opp-role-badge">{job.roleCategory}</span>}
                            {!canEdit && (
                                <span className="opp-role-badge bg-amber-50 text-amber-700 border border-amber-200">
                                    View Only
                                </span>
                            )}
                        </div>
                        <h2 className="opp-drawer-title">{job.title}</h2>
                        <div className="opp-drawer-company-row">
                            <div className="opp-drawer-company">
                                <Building2 size={16} />
                                <strong>{job.company}</strong>
                            </div>
                            {job.companyRating != null && (
                                <div className="opp-drawer-rating">
                                    <Star size={13} fill="#f59e0b" color="#f59e0b" />
                                    <span>{job.companyRating}</span>
                                    {job.companyReviews > 0 && <small>({job.companyReviews} reviews)</small>}
                                </div>
                            )}
                        </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <button
                            type="button"
                            className="opp-recommendations-btn"
                            onClick={() => navigate(`/admin/opportunity-pool/${job.id}/recommendations`)}
                            title="Find matching candidates from the parsed talent pool for this job"
                        >
                            <Sparkles size={14} className="text-amber-300" />
                            <span>View pool recommendations →</span>
                        </button>
                        <button className="opp-drawer-close" onClick={onClose} aria-label="Close details">
                            <X size={20} />
                        </button>
                    </div>
                </header>

                {/* Drawer Body */}
                <div className="opp-drawer-body">
                    {/* Talent Pool Recommendations Banner */}
                    <div className="opp-talent-match-banner">
                        <div className="opp-talent-match-info">
                            <div className="opp-talent-match-icon">
                                <Sparkles size={18} />
                            </div>
                            <div className="opp-talent-match-text">
                                <h4>Recommended Talent from Pool</h4>
                                <p>Discover pre-parsed candidate profiles from the talent pool matched against this external JD by skills, experience, and location.</p>
                            </div>
                        </div>
                        <button
                            type="button"
                            className="opp-talent-match-action"
                            onClick={() => navigate(`/admin/opportunity-pool/${job.id}/recommendations`)}
                        >
                            <span>View pool recommendations</span>
                            <ArrowUpRight size={14} />
                        </button>
                    </div>

                    {/* Quick Stats Grid */}
                    <div className="opp-drawer-meta-grid">
                        <div className="opp-meta-card">
                            <div className="opp-meta-icon"><Briefcase size={16} /></div>
                            <div>
                                <small>Experience</small>
                                <strong>{job.experienceStr || 'Not specified'}</strong>
                            </div>
                        </div>

                        <div className="opp-meta-card">
                            <div className="opp-meta-icon"><MapPin size={16} /></div>
                            <div>
                                <small>Locations</small>
                                <strong>
                                    {job.locations?.length > 0 ? job.locations.join(', ') : 'Not specified'}
                                </strong>
                            </div>
                        </div>

                        <div className="opp-meta-card">
                            <div className="opp-meta-icon"><Users size={16} /></div>
                            <div>
                                <small>Openings / Applicants</small>
                                <strong>
                                    {job.openings} {job.openings === 1 ? 'opening' : 'openings'}
                                    {job.applicantCount != null ? ` · ${job.applicantCount}+ applicants` : ''}
                                </strong>
                            </div>
                        </div>

                        {(job.salaryMin != null || job.salaryMax != null) ? (
                            <div className="opp-meta-card">
                                <div className="opp-meta-icon"><IndianRupee size={16} /></div>
                                <div>
                                    <small>Salary</small>
                                    <strong>
                                        ₹{job.salaryMin ? Number(job.salaryMin).toLocaleString() : '0'} - ₹{job.salaryMax ? Number(job.salaryMax).toLocaleString() : 'N/A'}
                                    </strong>
                                </div>
                            </div>
                        ) : (
                            <div className="opp-meta-card">
                                <div className="opp-meta-icon"><Clock size={16} /></div>
                                <div>
                                    <small>Posted / Observed</small>
                                    <strong>{job.postedRaw || 'Recently'}</strong>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Company Badges & Tags */}
                    {job.companyBadges?.length > 0 && (
                        <div className="opp-drawer-section">
                            <h3 className="opp-section-heading">Industries & Badges</h3>
                            <div className="opp-badges-list">
                                {job.companyBadges.map((b, i) => (
                                    <span key={i} className="opp-company-badge-pill">{b}</span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Skills Required */}
                    {job.skills?.length > 0 && (
                        <div className="opp-drawer-section">
                            <h3 className="opp-section-heading">
                                <Sparkles size={16} /> Required Technical Skills ({job.skills.length})
                            </h3>
                            <div className="opp-skills-cloud">
                                {job.skills.map((s, i) => (
                                    <span key={i} className="opp-skill-pill primary">{s}</span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Preferred Skills */}
                    {job.preferredSkills?.length > 0 && (
                        <div className="opp-drawer-section">
                            <h3 className="opp-section-heading">
                                <CheckCircle2 size={16} /> Preferred Skills
                            </h3>
                            <div className="opp-skills-cloud">
                                {job.preferredSkills.map((s, i) => (
                                    <span key={i} className="opp-skill-pill secondary">{s}</span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Education & Qualifications */}
                    {(job.degrees?.length > 0 || job.specializations?.length > 0) && (
                        <div className="opp-drawer-section">
                            <h3 className="opp-section-heading">
                                <GraduationCap size={16} /> Education & Qualifications
                            </h3>
                            <div className="opp-edu-tags">
                                {job.degrees?.map((d, i) => (
                                    <span key={`deg-${i}`} className="opp-edu-pill">{d}</span>
                                ))}
                                {job.specializations?.map((sp, i) => (
                                    <span key={`spec-${i}`} className="opp-edu-pill spec">{sp}</span>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Full Job Description */}
                    <div className="opp-drawer-section">
                        <h3 className="opp-section-heading">Job Description</h3>
                        <div className="opp-description-content">
                            {job.description?.trim() ? (
                                job.description.trim()
                            ) : (
                                <p className="opp-no-desc">No detailed text description available for this posting.</p>
                            )}
                        </div>
                    </div>
                </div>

                {/* Drawer Footer */}
                <footer className="opp-drawer-footer">
                    <button
                        type="button"
                        className="opp-recommendations-btn"
                        onClick={() => navigate(`/admin/opportunity-pool/${job.id}/recommendations`)}
                    >
                        <Sparkles size={13} className="text-amber-300" />
                        <span>View pool recommendations →</span>
                    </button>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {job.url && (
                            <a
                                href={job.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="opp-apply-button"
                            >
                                <span>View Original Posting on {job.source?.toUpperCase() || 'Site'}</span>
                                <ExternalLink size={16} />
                            </a>
                        )}
                        <button className="opp-drawer-close-btn" onClick={onClose}>
                            Close
                        </button>
                    </div>
                </footer>
            </aside>
        </div>
    );
}
