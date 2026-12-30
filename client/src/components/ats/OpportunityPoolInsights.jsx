import { createElement, useState } from 'react';
import {
    ArrowUpRight, Briefcase, MapPin, Sparkles, Building2,
    BarChart3, Users, Layers
} from 'lucide-react';
import './ClientPoolInsights.css';

const number = value => Number(value || 0).toLocaleString();
const colors = ['#0d2352', '#4a7c3f', '#f28c62', '#659bb5', '#9981b9'];
const percent = (count, total) => total ? Math.round(count / total * 100) : 0;

function ChartHeading({ icon, title, description }) {
    return (
        <div className="pool-focus-chart-heading">
            <span className="pool-focus-icon">{createElement(icon, { size: 19 })}</span>
            <div>
                <h3>{title}</h3>
                <p>{description}</p>
            </div>
        </div>
    );
}

function Ranking({ title, description, items, dimension, onApplyFilter, icon, limit = 5, unit = 'jobs' }) {
    const top = items.slice(0, limit);
    const total = items.reduce((sum, item) => sum + item.count, 0);

    return (
        <article className={`pool-focus-chart pool-focus-${dimension}`}>
            <ChartHeading icon={icon} title={title} description={description} />
            {top.length ? (
                <>
                    <div className="pool-chart-summary">
                        <strong>
                            {number(items.length)}{' '}
                            <span>
                                recorded {dimension === 'company' ? 'employers' : dimension === 'skills' ? 'skills' : dimension === 'department' ? 'departments' : `${dimension}s`}
                            </span>
                        </strong>
                        <span>Openings / share*</span>
                    </div>
                    <div className="pool-focus-bars">
                        {top.map((item, index) => (
                            <button
                                type="button"
                                key={item.label}
                                disabled={!onApplyFilter}
                                onClick={() => onApplyFilter?.(dimension, dimension === 'skills' ? [item.label] : item.label)}
                                aria-label={`View ${item.label}: ${number(item.count)} ${unit}, ${percent(item.count, total)} percent`}
                            >
                                <span className="pool-rank-number">{String(index + 1).padStart(2, '0')}</span>
                                <span className="pool-rank-content">
                                    <span className="pool-focus-bar-label">
                                        <span>{item.label}</span>
                                        <strong>
                                            {number(item.count)}
                                            <small>{percent(item.count, total)}%</small>
                                            <ArrowUpRight size={14} />
                                        </strong>
                                    </span>
                                    <span className="pool-focus-track" aria-hidden="true">
                                        <span style={{ width: `${top[0]?.count ? (item.count / top[0].count) * 100 : 0}%` }} />
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                </>
            ) : (
                <p className="pool-focus-empty">No {dimension} details recorded yet.</p>
            )}
            <footer>
                Top {top.length} of {number(items.length)} · Bars scaled to the largest group
                <br />
                *Share of recorded entries. Select a row to explore matching opportunities.
            </footer>
        </article>
    );
}

function ExperienceMix({ items, onApplyFilter }) {
    const [hovered, setHovered] = useState(null);
    const total = items.reduce((sum, item) => sum + item.count, 0);
    const active = items.find(item => item.label === hovered);
    const circumference = 2 * Math.PI * 78;

    return (
        <article className="pool-focus-chart pool-experience">
            <ChartHeading icon={BarChart3} title="Experience Levels" description="Target seniority spread" />
            {total ? (
                <div className="pool-donut-layout">
                    <div className="pool-donut-wrap">
                        <svg viewBox="0 0 200 200" role="img" aria-label={`Experience distribution: ${items.map(item => `${item.label}, ${number(item.count)} jobs`).join('; ')}`}>
                            <circle cx="100" cy="100" r="78" fill="none" stroke="#edf1f5" strokeWidth="23" />
                            {items.map((item, index) => {
                                const offset = (items.slice(0, index).reduce((sum, band) => sum + band.count, 0) / total) * circumference;
                                const length = (item.count / total) * circumference;
                                return (
                                    <circle
                                        key={item.label}
                                        cx="100"
                                        cy="100"
                                        r="78"
                                        fill="none"
                                        stroke={colors[index % colors.length]}
                                        strokeWidth={active?.label === item.label ? 29 : 23}
                                        strokeDasharray={`${length} ${circumference - length}`}
                                        strokeDashoffset={-offset}
                                        transform="rotate(-90 100 100)"
                                        opacity={active && active.label !== item.label ? 0.3 : 1}
                                        onMouseEnter={() => setHovered(item.label)}
                                        onMouseLeave={() => setHovered(null)}
                                    >
                                        <title>{item.label}: {number(item.count)} jobs ({percent(item.count, total)}%)</title>
                                    </circle>
                                );
                            })}
                        </svg>
                        <div className="pool-donut-center" aria-hidden="true">
                            <strong>{number(active?.count ?? total)}</strong>
                            <span>{active ? active.label : 'Recorded jobs'}</span>
                            <small>{active ? `${percent(active.count, total)}% of total` : `${items.length} seniority bands`}</small>
                        </div>
                    </div>
                    <div className="pool-donut-legend">
                        {items.map((item, index) => {
                            const lbl = item.label || '';
                            const filterVal = lbl.includes('0-2') ? '0-2' : lbl.includes('3-5') ? '3-5' : lbl.includes('6-8') ? '6-8' : '9+';
                            return (
                                <button
                                    type="button"
                                    key={item.label}
                                    disabled={!onApplyFilter}
                                    onMouseEnter={() => setHovered(item.label)}
                                    onMouseLeave={() => setHovered(null)}
                                    onClick={() => onApplyFilter?.('experience', filterVal)}
                                    aria-label={`View ${item.label}: ${number(item.count)} jobs`}
                                >
                                    <i style={{ background: colors[index % colors.length] }} />
                                    <span>{item.label}<small>{number(item.count)} jobs</small></span>
                                    <strong>{percent(item.count, total)}%</strong>
                                    <ArrowUpRight size={14} />
                                </button>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <p className="pool-focus-empty">Experience details will appear here as postings are added.</p>
            )}
            <footer>
                Share of recorded experience entries · Missing experience excluded
                <br />
                Hover or focus a band for detail. Select a legend row to view matching opportunities.
            </footer>
        </article>
    );
}

export default function OpportunityPoolInsights({ stats, onApplyFilter, loading = false }) {
    const [limit, setLimit] = useState(10);

    if (!stats) {
        return (
            <div className="pool-chart-loading" role="status" style={{ padding: '60px 20px', textAlign: 'center' }}>
                <span /><span /><span />
                <p>Preparing market opportunity breakdowns…</p>
            </div>
        );
    }

    // Format data for rankings
    const skillItems = (stats.topSkills || []).map(s => ({ label: s.skill_name || 'Unknown', count: Number(s.count || 0) }));
    const locationItems = (stats.topLocations || []).map(l => ({ label: l.location || 'Unknown', count: Number(l.count || 0) }));
    const experienceItems = (stats.expDistribution || []).map(e => ({ label: e.bracket || 'Unknown', count: Number(e.count || 0) }));
    const departmentItems = (stats.departmentBreakdown || []).map(d => ({ label: d.department || 'Unknown', count: Number(d.count || 0) }));
    const employerItems = (stats.topEmployers || []).map(e => ({ label: e.company || 'Unknown', count: Number(e.count || 0) }));

    const topSkill = skillItems[0];
    const topLoc = locationItems[0];
    const topExp = experienceItems[0];

    const expLbl = topExp?.label || '';
    const takeaways = [
        topSkill && {
            label: 'Highest in-demand technical skill',
            dimension: 'skills',
            value: [topSkill.label],
            count: topSkill.count,
            text: `${topSkill.label} leads the market with ${topSkill.count} active postings. Match candidates with this skill first.`
        },
        topLoc && {
            label: 'Strongest geographic hiring hub',
            dimension: 'location',
            value: topLoc.label,
            count: topLoc.count,
            text: `${topLoc.label} represents the largest concentration of open engineering positions (${topLoc.count} jobs).`
        },
        topExp && {
            label: 'Core seniority sweet spot',
            dimension: 'experience',
            value: expLbl.includes('0-2') ? '0-2' : expLbl.includes('3-5') ? '3-5' : expLbl.includes('6-8') ? '6-8' : '9+',
            count: topExp.count,
            text: `${topExp.label} is the most requested hiring band across companies (${topExp.count} jobs).`
        },
    ].filter(Boolean);

    return (
        <section className="pool-focus" aria-label="Opportunity market insights" aria-busy={loading}>
            <header className="pool-focus-header">
                <div>
                    <span className="pool-focus-eyebrow">
                        <Sparkles size={14} /> MARKET INTELLIGENCE
                    </span>
                    <h2>A clearer picture of external job demand.</h2>
                    <p>Analyze in-demand technical skills, hiring locations, seniority distributions, and top hiring employers.</p>
                </div>
                <span className="pool-focus-scope">
                    <Users size={14} />
                    {loading ? 'Loading overview…' : `${number(stats.totalJobs)} opportunities · Active market pool`}
                </span>
            </header>

            {loading ? (
                <div className="pool-chart-loading" role="status">
                    <span /><span /><span />
                    <p>Preparing market opportunity breakdowns…</p>
                </div>
            ) : (
                <>
                    <div className="pool-explorer-toolbar">
                        <span>
                            <span className="pool-explorer-dot" />
                            Select a chart row to explore matching job opportunities
                        </span>
                        <div aria-label="Ranking size">
                            {[5, 10, 15].map(size => (
                                <button
                                    key={size}
                                    type="button"
                                    aria-pressed={limit === size}
                                    onClick={() => setLimit(size)}
                                >
                                    Top {size}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="pool-focus-charts">
                        {/* 1. Hiring Locations */}
                        <Ranking
                            title="Hiring Locations"
                            description="Major technical hubs"
                            items={locationItems}
                            dimension="location"
                            icon={MapPin}
                            onApplyFilter={onApplyFilter}
                            limit={limit}
                        />

                        {/* 2. Experience Levels (Donut Chart) */}
                        <ExperienceMix
                            items={experienceItems}
                            onApplyFilter={onApplyFilter}
                        />

                        {/* 3. Top Departments */}
                        <Ranking
                            title="Top Departments"
                            description="Functional role divisions"
                            items={departmentItems}
                            dimension="department"
                            icon={Layers}
                            onApplyFilter={onApplyFilter}
                            limit={limit}
                        />

                        {/* 4. Skills in Demand */}
                        <Ranking
                            title="Skills in Demand"
                            description="Most frequently required technical competencies across positions"
                            items={skillItems}
                            dimension="skills"
                            icon={Sparkles}
                            onApplyFilter={onApplyFilter}
                            limit={limit}
                        />

                        {/* 5. Top Hiring Employers */}
                        <Ranking
                            title="Top Hiring Employers"
                            description="Companies with the highest volume of open opportunities"
                            items={employerItems}
                            dimension="company"
                            icon={Building2}
                            onApplyFilter={onApplyFilter}
                            limit={limit}
                        />
                    </div>

                    {/* Strategic Takeaways Box */}
                    <div className="pool-focus-takeaways">
                        <div className="pool-focus-takeaways-heading">
                            <Sparkles size={17} />
                            <h3>Turn market demand into candidate placements</h3>
                            <span>From recorded opportunity data</span>
                        </div>
                        {takeaways.length ? (
                            <div className="pool-focus-actions">
                                {takeaways.map(({ label, dimension, value, count, text }, index) => (
                                    <article key={dimension}>
                                        <span className="pool-focus-step">MARKET PATTERN 0{index + 1}</span>
                                        <strong className="pool-takeaway-count">
                                            {number(count)}
                                            <span>jobs</span>
                                        </strong>
                                        <h4>{label}</h4>
                                        <p>{text}</p>
                                        {onApplyFilter && (
                                            <button
                                                type="button"
                                                onClick={() => onApplyFilter(dimension, value)}
                                            >
                                                Explore opportunities <ArrowUpRight size={15} />
                                            </button>
                                        )}
                                    </article>
                                ))}
                            </div>
                        ) : (
                            <p className="pool-focus-empty">No takeaways available yet.</p>
                        )}
                    </div>

                    <p className="pool-focus-note">
                        Full-market opportunity view, independent of directory filters. Percentages use recorded entries for each dimension, exclude missing details, and may not sum to 100% after rounding.
                    </p>
                </>
            )}
        </section>
    );
}
