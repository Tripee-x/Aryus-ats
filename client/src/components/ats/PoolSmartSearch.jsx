import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import apiClient from '../../api/apiClient';
import { Profile, TalentCandidateTable } from './TalentCandidateViews';
// The profile dialog's matched/missing skill styles live with the recommendations page.
import '../../pages/admin/JobRecommendationsPage.css';

const PAGE_SIZE = 15;
const EXAMPLES = [
    'Java developers in Pune with Kafka, 5+ years',
    'ENOVIA consultants with MQL, ideally from Infosys',
    'CATIA designers in Bangalore, 3-6 years',
];

function experienceLabel({ minExperience: min, maxExperience: max }) {
    if (min != null && max != null) return `${min}–${max} years`;
    if (min != null) return `${min}+ years`;
    if (max != null) return `Up to ${max} years`;
    return null;
}

// What the search understood, one removable chip per condition. Removing one re-runs
// the edited reading directly, so a misread query is fixed without retyping it.
function chipsFor(interpretation) {
    const chips = [];
    if (interpretation.role) chips.push({ key: 'role', label: `Role: ${interpretation.role}` });
    for (const skill of interpretation.skills) {
        const also = skill.variants.length ? ` (also ${skill.variants.slice(0, 2).join(', ')}${skill.variants.length > 2 ? '…' : ''})` : '';
        chips.push({ key: 'skills', value: skill.label, label: `Skill: ${skill.label}${also}`, muted: !skill.inPool });
    }
    for (const skill of interpretation.preferredSkills) {
        chips.push({ key: 'preferredSkills', value: skill.label, label: `Nice to have: ${skill.label}`, muted: !skill.inPool });
    }
    const years = experienceLabel(interpretation);
    if (years) chips.push({ key: 'experience', label: years });
    for (const location of interpretation.locations) chips.push({ key: 'locations', value: location, label: `In ${location}` });
    for (const employer of interpretation.employers) chips.push({ key: 'employers', value: employer, label: `From ${employer}` });
    return chips;
}

function withoutChip(spec, chip) {
    if (chip.key === 'experience') return { ...spec, minExperience: null, maxExperience: null };
    if (chip.key === 'role') return { ...spec, role: null };
    return { ...spec, [chip.key]: spec[chip.key].filter(value => value !== chip.value) };
}

export default function PoolSmartSearch({ onView, onDownload, downloadingId }) {
    const [query, setQuery] = useState('');
    const [result, setResult] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState(null);
    const inFlight = useRef(null);

    useEffect(() => () => inFlight.current?.abort(), []);

    const run = async body => {
        inFlight.current?.abort();
        const controller = new AbortController();
        inFlight.current = controller;
        setLoading(true);
        setError('');
        try {
            const { data } = await apiClient.post('/ats/client-pool/search', body, { signal: controller.signal });
            if (controller.signal.aborted) return;
            setResult(data);
            setPage(1);
        } catch (err) {
            if (controller.signal.aborted) return;
            setResult(null);
            setError(err.response?.data?.error || 'Search could not be completed. Please retry.');
        } finally {
            if (!controller.signal.aborted) setLoading(false);
        }
    };

    const search = text => {
        const trimmed = text.trim();
        if (trimmed) run({ query: trimmed });
    };

    const candidates = result?.candidates || [];
    const pages = Math.max(1, Math.ceil(candidates.length / PAGE_SIZE));
    const unlisted = result ? [...result.interpretation.skills, ...result.interpretation.preferredSkills].filter(skill => !skill.inPool) : [];

    return (
        <section className="talent-directory tp-smart-search">
            <div className="talent-directory-heading">
                <div>
                    <h2>Describe who you need {result && <span>{result.total}</span>}</h2>
                    <p>Write it the way you would say it. Matches are ranked by role, skills, experience, location and employer.</p>
                </div>
            </div>

            <form className="tp-recruiter-search tp-smart-form" onSubmit={event => { event.preventDefault(); search(query); }}>
                <Sparkles size={18} />
                <input
                    aria-label="Describe the candidate you are looking for"
                    value={query}
                    maxLength={300}
                    onChange={event => setQuery(event.target.value)}
                    placeholder="e.g. Java developers in Pune with Kafka, 5+ years"
                />
                <button type="submit" className="tp-button tp-primary" disabled={loading || !query.trim()}>
                    {loading ? <RefreshCw className="tp-spin" size={14} /> : <Search size={14} />} Search
                </button>
            </form>

            {!result && !loading && !error && (
                <div className="tp-smart-examples">
                    <span>Try</span>
                    {EXAMPLES.map(example => (
                        <button type="button" key={example} onClick={() => { setQuery(example); search(example); }}>{example}</button>
                    ))}
                </div>
            )}

            {result && (
                <div className="tp-smart-reading">
                    <div className="tp-active-filters" aria-label="How the search was read">
                        <span className="tp-smart-reading-label">Searching for</span>
                        {chipsFor(result.interpretation).map(chip => (
                            <button
                                type="button"
                                key={`${chip.key}:${chip.value ?? ''}`}
                                className={chip.muted ? 'tp-smart-chip-muted' : undefined}
                                disabled={loading}
                                onClick={() => run({ spec: withoutChip(result.spec, chip) })}
                            >
                                {chip.label}
                                <X size={12} />
                                <span className="sr-only">Remove this condition</span>
                            </button>
                        ))}
                    </div>
                    {result.parsedBy === 'rules' && (
                        <p className="tp-smart-note">The AI reader was unavailable, so your words were matched against the skills, cities and employers already in the pool. Remove anything it misread.</p>
                    )}
                    {unlisted.length > 0 && (
                        <p className="tp-smart-note">No one in the pool lists {unlisted.map(skill => skill.label).join(', ')} as a skill, so {unlisted.length === 1 ? 'it cannot' : 'they cannot'} count for anyone.</p>
                    )}
                    {result.total > candidates.length && (
                        <p className="tp-smart-note">Showing the best {candidates.length} of {result.total} matches. Add a skill, location or years to narrow it.</p>
                    )}
                </div>
            )}

            {loading ? (
                <div className="tp-empty" role="status"><RefreshCw className="tp-spin" size={24} />Searching the pool…</div>
            ) : error ? (
                <div className="tp-empty" role="alert">{error}</div>
            ) : result && !candidates.length ? (
                <div className="tp-empty">
                    <Search size={28} />
                    <h3>No one in the pool matches this search</h3>
                    <p>Remove a condition above, or describe the role more broadly.</p>
                </div>
            ) : result ? (
                <>
                    <TalentCandidateTable
                        candidates={candidates.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)}
                        onProfile={setSelected}
                        onView={onView}
                        onDownload={onDownload}
                        downloadingId={downloadingId}
                    />
                    <footer className="talent-pagination">
                        <span>{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, candidates.length)} of {candidates.length} ranked candidates</span>
                        <div>
                            <button className="tp-icon-button" disabled={page <= 1} onClick={() => setPage(p => p - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button>
                            <span>Page {page} of {pages}</span>
                            <button className="tp-icon-button" disabled={page >= pages} onClick={() => setPage(p => p + 1)} aria-label="Next page"><ChevronRight size={16} /></button>
                        </div>
                    </footer>
                </>
            ) : null}

            {selected && (
                <Profile
                    candidate={selected}
                    job={{ requiredSkills: result?.spec?.skills || [] }}
                    onClose={() => setSelected(null)}
                />
            )}
        </section>
    );
}
