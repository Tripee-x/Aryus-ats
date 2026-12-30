import { ArrowUpRight, Briefcase, MapPin, Sparkles, Building2, BarChart3, Users } from 'lucide-react';
import { createElement, useState } from 'react';
import './ClientPoolInsights.css';

const number = value => Number(value || 0).toLocaleString();
const colors = ['#0d2352', '#4a7c3f', '#f28c62', '#659bb5', '#9981b9'];
const percent = (count, total) => total ? Math.round(count / total * 100) : 0;

function ranked(facets, key) {
    return (facets[key] || [])
        .filter(item => typeof item.value === 'string' && !/^(\s*|unknown|unspecified|not specified|n\/a|na|none|-|\.\.\.)$/i.test(item.value.trim()))
        .map(item => ({ label: key === 'experience' ? item.value.replace(/\s+years?$/i, '').trim() : item.value, count: Number(item.count) }))
        .filter(item => Number.isFinite(item.count) && item.count > 0)
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function ChartHeading({ icon, title, description }) {
    return <div className="pool-focus-chart-heading">
        <span className="pool-focus-icon">{createElement(icon, { size: 19 })}</span>
        <div><h3>{title}</h3><p>{description}</p></div>
    </div>;
}

function Ranking({ title, description, items, dimension, onApplyFilter, icon, limit }) {
    const top = items.slice(0, limit);
    const total = items.reduce((sum, item) => sum + item.count, 0);
    return <article className={`pool-focus-chart pool-focus-${dimension}`}>
        <ChartHeading icon={icon} title={title} description={description} />
        {top.length ? <>
            <div className="pool-chart-summary"><strong>{number(items.length)} <span>recorded {dimension === 'company' ? 'employers' : `${dimension}s`}</span></strong><span>Profiles / share*</span></div>
            <div className="pool-focus-bars">
                {top.map((item, index) => <button type="button" key={item.label} disabled={!onApplyFilter}
                    onClick={() => onApplyFilter?.(dimension, item.label)}
                    aria-label={`View ${item.label} candidates: ${number(item.count)} profiles, ${percent(item.count, total)} percent of recorded ${dimension} entries`}>
                    <span className="pool-rank-number">{String(index + 1).padStart(2, '0')}</span>
                    <span className="pool-rank-content">
                        <span className="pool-focus-bar-label"><span>{item.label}</span><strong>{number(item.count)}<small>{percent(item.count, total)}%</small><ArrowUpRight size={14} /></strong></span>
                        <span className="pool-focus-track" aria-hidden="true"><span style={{ width: `${item.count / top[0].count * 100}%` }} /></span>
                    </span>
                </button>)}
            </div>
        </> : <p className="pool-focus-empty">No {dimension} details recorded yet.</p>}
        <footer>Top {top.length} of {number(items.length)} · Bars scaled to the largest group<br />*Share of recorded {dimension} entries. Select a row to explore.</footer>
    </article>;
}

function ExperienceMix({ items, onApplyFilter }) {
    const [hovered, setHovered] = useState(null);
    const order = ['0-3', '4-7', '8-12', '13+'];
    const bands = [...items].sort((a, b) => {
        const aIndex = order.indexOf(a.label), bIndex = order.indexOf(b.label);
        return (aIndex < 0 ? order.length : aIndex) - (bIndex < 0 ? order.length : bIndex) || a.label.localeCompare(b.label);
    });
    const total = bands.reduce((sum, item) => sum + item.count, 0);
    const active = bands.find(item => item.label === hovered);
    const circumference = 2 * Math.PI * 78;
    return <article className="pool-focus-chart pool-experience">
        <ChartHeading icon={BarChart3} title="The experience mix" description="See how your pool is distributed across seniority bands." />
        {total ? <div className="pool-donut-layout">
            <div className="pool-donut-wrap">
                <svg viewBox="0 0 200 200" role="img" aria-label={`Experience distribution: ${bands.map(item => `${item.label} years, ${number(item.count)} profiles`).join('; ')}`}>
                    <circle cx="100" cy="100" r="78" fill="none" stroke="#edf1f5" strokeWidth="23" />
                    {bands.map((item, index) => {
                        const offset = bands.slice(0, index).reduce((sum, band) => sum + band.count, 0) / total * circumference;
                        const length = item.count / total * circumference;
                        return <circle key={item.label} cx="100" cy="100" r="78" fill="none" stroke={colors[index % colors.length]}
                            strokeWidth={active?.label === item.label ? 29 : 23} strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset}
                            transform="rotate(-90 100 100)" opacity={active && active.label !== item.label ? .3 : 1}
                            onMouseEnter={() => setHovered(item.label)} onMouseLeave={() => setHovered(null)}>
                            <title>{item.label} years: {number(item.count)} profiles ({percent(item.count, total)}%)</title>
                        </circle>;
                    })}
                </svg>
                <div className="pool-donut-center" aria-hidden="true"><strong>{number(active?.count ?? total)}</strong><span>{active ? `${active.label} years` : 'Experience recorded'}</span><small>{active ? `${percent(active.count, total)}% of recorded entries` : `${bands.length} experience bands`}</small></div>
            </div>
            <div className="pool-donut-legend">
                {bands.map((item, index) => <button type="button" key={item.label} disabled={!onApplyFilter}
                    onMouseEnter={() => setHovered(item.label)} onMouseLeave={() => setHovered(null)} onFocus={() => setHovered(item.label)} onBlur={() => setHovered(null)}
                    onClick={() => onApplyFilter?.('experience', item.label)} aria-label={`View ${item.label} years experience: ${number(item.count)} candidates`}>
                    <i style={{ background: colors[index % colors.length] }} /><span>{item.label} years<small>{number(item.count)} profiles</small></span><strong>{percent(item.count, total)}%</strong><ArrowUpRight size={14} />
                </button>)}
            </div>
        </div> : <p className="pool-focus-empty">Experience details will appear here as profiles are added.</p>}
        <footer>Share of recorded experience entries · Missing experience excluded<br />Hover or focus a band for detail. Select a legend row to view candidates.</footer>
    </article>;
}

export default function ClientPoolInsights({ facets = {}, totalCandidates = 0, onApplyFilter, loading = false }) {
    const [limit, setLimit] = useState(5);
    const roles = ranked(facets, 'role');
    const locations = ranked(facets, 'location');
    const experienceBands = ranked(facets, 'experience');
    const employers = ranked(facets, 'company');
    const experience = experienceBands[0];
    const employer = employers[0];
    const leadRole = roles[0];
    const takeaways = [
        leadRole && { label: 'Your deepest expertise', dimension: 'role', item: leadRole,
            text: `${leadRole.label} leads the role groups. Start here when a matching requirement lands.` },
        experience && { label: 'Your seniority sweet spot', dimension: 'experience', item: experience,
            text: `${experience.label} years is the most common experience band. Explore it against your client's seniority needs.` },
        employer && { label: 'A domain worth exploring', dimension: 'company', item: employer,
            text: `${employer.label} is the most represented employer. Review these profiles for relevant domain experience.` },
    ].filter(Boolean);

    return <section className="pool-focus" aria-label="Recruiting insights" aria-busy={loading}>
        <header className="pool-focus-header">
            <div><span className="pool-focus-eyebrow"><Sparkles size={14} />TALENT EXPLORER</span>
                <h2>A clearer picture of your talent.</h2>
                <p>Explore the expertise, experience, and locations behind your next shortlist.</p>
            </div>
            <span className="pool-focus-scope"><Users size={14} />{loading ? 'Loading overview…' : `${number(totalCandidates)} candidates · Full pool`}</span>
        </header>
        {loading ? <div className="pool-chart-loading" role="status"><span /><span /><span /><p>Preparing your talent breakdowns…</p></div> : <>
            <div className="pool-explorer-toolbar"><span><span className="pool-explorer-dot" />Select a chart row to explore matching candidates</span><div aria-label="Ranking size">{[5, 10].map(size => <button key={size} type="button" aria-pressed={limit === size} onClick={() => setLimit(size)}>Top {size}</button>)}</div></div>
            <div className="pool-focus-charts">
                <Ranking title="Expertise at a glance" description="Your largest role groups, ranked by candidate count." items={roles} dimension="role" icon={Briefcase} onApplyFilter={onApplyFilter} limit={limit} />
                <ExperienceMix items={experienceBands} onApplyFilter={onApplyFilter} />
                <Ranking title="Your talent footprint" description="Where recorded candidate locations are concentrated." items={locations} dimension="location" icon={MapPin} onApplyFilter={onApplyFilter} limit={limit} />
                <Ranking title="Employer backgrounds" description="The organisations represented across your talent pool." items={employers} dimension="company" icon={Building2} onApplyFilter={onApplyFilter} limit={limit} />
            </div>
            <div className="pool-focus-takeaways">
                <div className="pool-focus-takeaways-heading"><Sparkles size={17} /><h3>Turn a pattern into a shortlist</h3><span>From your recorded pool data</span></div>
                {takeaways.length ? <div className="pool-focus-actions">{takeaways.map(({ label, dimension, item, text }, index) => <article key={dimension}>
                    <span className="pool-focus-step">OPPORTUNITY 0{index + 1}</span><strong className="pool-takeaway-count">{number(item.count)}<span>profiles</span></strong><h4>{label}</h4><p>{text}</p>
                    {onApplyFilter && <button type="button" onClick={() => onApplyFilter(dimension, item.label)}>Explore candidates<ArrowUpRight size={15} /></button>}
                </article>)}</div> : <p className="pool-focus-empty">Add candidate role, experience, or employer details to see sourcing takeaways.</p>}
            </div>
            <p className="pool-focus-note">Full-pool view, independent of directory filters. Percentages use recorded entries for each dimension, exclude missing details, and may not sum to 100% after rounding. Profile counts do not indicate availability or job fit.</p>
        </>}
    </section>;
}
