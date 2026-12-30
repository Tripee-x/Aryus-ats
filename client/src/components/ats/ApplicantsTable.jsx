import HeadlineScore from './HeadlineScore';
import PipelineStatusTag from './PipelineStatusTag';
import ShortReason from './ShortReason';
import { formatISTDate } from '../../utils/dateUtils';

/**
 * THE APPLICANTS TABLE, FITTED TO THE SCREEN.
 *
 * Both portals rendered their own copy of this table, each column pinned to a
 * minimum width and the whole thing to min-w-[1000px]. On an ordinary laptop
 * (a 1366px screen leaves ~1060px beside the sidebar) that was 220px of
 * sideways scroll on the one screen a recruiter lives in, with the Status and
 * Applied columns off the edge. The company copy had also drifted: it still
 * said "Tech / HR" for numbers that now mean "key signals / essentials", and
 * never showed the engine's one-line summary or the duplicate-account flag.
 *
 * One table, laid out with fixed column shares so it is always exactly as wide
 * as its container: text wraps or truncates inside its cell instead of pushing
 * the row wider. Below ~880px of content width it scrolls, because ten columns
 * cannot honestly fit a tablet; above that — every laptop — it never does.
 */

const safeParseJSON = (s) => { try { return JSON.parse(s); } catch { return []; } };

// Column shares, in percent. They sum to 100 so table-fixed can lay the row out
// without measuring content — the fit does not depend on what is in the cells.
const COLS = [
    ['candidate', 20], ['role', 13], ['ats', 7], ['signals', 10], ['exp', 5],
    ['skills', 14], ['notice', 6], ['status', 11], ['applied', 7], ['actions', 7],
];

const TH = 'px-2.5 py-2.5 text-left text-[0.66rem] font-bold text-slate-400 uppercase tracking-wider';
const TH_SORT = `${TH} cursor-pointer hover:text-slate-600 select-none`;
const TD = 'px-2.5 py-2.5 align-top';

export default function ApplicantsTable({ applications, filters, onSort, candidateUnreadMap, basePath, navigate }) {
    const arrow = (field) => (filters.sortBy === field ? (filters.sortOrder === 'desc' ? ' ↓' : ' ↑') : '');
    const open = (id) => navigate(`${basePath}/candidate/${id}`);

    return (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
            <table className="w-full min-w-[880px] table-fixed text-sm border-collapse">
                <colgroup>
                    {COLS.map(([key, pct]) => <col key={key} style={{ width: `${pct}%` }} />)}
                </colgroup>
                <thead>
                    <tr className="bg-slate-50 border-b border-slate-200">
                        <th className={TH_SORT} onClick={() => onSort('name')}>Candidate{arrow('name')}</th>
                        <th className={TH}>Role</th>
                        <th className={TH_SORT} onClick={() => onSort('atsScore')}>ATS{arrow('atsScore')}</th>
                        <th className={TH}>Signals</th>
                        <th className={TH_SORT} onClick={() => onSort('experience')}>Exp{arrow('experience')}</th>
                        <th className={TH}>Key skills</th>
                        <th className={TH}>Notice</th>
                        <th className={TH}>Status</th>
                        <th className={TH_SORT} onClick={() => onSort('date')}>Applied{arrow('date')}</th>
                        <th className={`${TH} text-right`}>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {applications.length === 0 ? (
                        <tr>
                            <td colSpan={COLS.length} className="px-3 py-10 text-center text-slate-400 text-sm">No applicants found</td>
                        </tr>
                    ) : applications.map((app) => {
                        const matched = safeParseJSON(app.matchedSkills);
                        const missing = safeParseJSON(app.missingSkills);
                        const scores = (() => { try { return JSON.parse(app.atsBreakdown || '{}'); } catch { return {}; } })();
                        // The last scoring job failed and nothing has scored since.
                        const scoringBlocked = Boolean(app.atsFailureReason) && app.atsScore == null;
                        const summary = app.assignmentSummary;
                        const isMissed = summary && summary.status !== 'COMPLETED' && (summary.expired || summary.status === 'EXPIRED')
                            && ['ai_round', 'interview_assigned'].includes(app.pipelineStage || app.status);
                        const unread = candidateUnreadMap ? candidateUnreadMap[app.id] : 0;
                        // Four pills at most: the count line above them already says how many.
                        const shownSkills = [...matched.slice(0, 3).map((s) => [s, true]), ...missing.slice(0, 1).map((s) => [s, false])].slice(0, 4);
                        const hidden = matched.length + missing.length - shownSkills.length;

                        return (
                            <tr
                                key={app.id}
                                onClick={() => open(app.id)}
                                className={`border-b border-slate-100 cursor-pointer hover:bg-slate-50 transition-colors group${isMissed ? ' bg-red-50 border-l-2 border-l-red-400' : ''}`}
                            >
                                <td className={TD}>
                                    <div className="font-semibold text-slate-900 text-xs truncate" title={app.candidate?.name || ''}>{app.candidate?.name || '—'}</div>
                                    <div className="text-[0.7rem] text-slate-400 mt-0.5 truncate" title={app.candidate?.email || ''}>{app.candidate?.email}</div>
                                    {(unread > 0 || app.duplicateOfId) && (
                                        <div className="flex items-center gap-1 flex-wrap mt-1">
                                            {unread > 0 && (
                                                <span className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold whitespace-nowrap" title={`${unread} pending message${unread > 1 ? 's' : ''}`}>
                                                    💬 {unread} pending
                                                </span>
                                            )}
                                            {app.duplicateOfId && (
                                                <button
                                                    type="button"
                                                    onClick={(e) => { e.stopPropagation(); open(app.duplicateOfId); }}
                                                    className="inline-flex items-center px-1.5 py-0.5 rounded-full bg-violet-100 text-violet-800 text-[10px] font-bold whitespace-nowrap hover:bg-violet-200"
                                                    title="Another account on this job shares this resume, phone or email. Click to open the earlier application."
                                                >
                                                    Possible duplicate
                                                </button>
                                            )}
                                        </div>
                                    )}
                                    {/* The one human sentence the engine writes about this person. */}
                                    {app.aiSummary && (
                                        <div className="text-[0.7rem] text-slate-500 mt-1 leading-snug line-clamp-2" title={app.aiSummary}>
                                            {app.aiSummary}
                                        </div>
                                    )}
                                    {scoringBlocked && (
                                        // The row opens the candidate on click; "details" must only expand.
                                        <div onClick={(e) => e.stopPropagation()}>
                                            <ShortReason text={app.atsFailureReason} className="block text-[0.7rem] text-amber-800 mt-1 leading-snug" />
                                        </div>
                                    )}
                                </td>
                                <td className={TD}>
                                    <div className="font-medium text-slate-700 text-xs line-clamp-2 leading-snug" title={app.job?.title || ''}>{app.job?.title || '—'}</div>
                                    {app.job?.id && <div className="text-[0.65rem] text-slate-400 font-mono mt-0.5">#{app.job.id.slice(-6).toUpperCase()}</div>}
                                </td>
                                <td className={`${TD} overflow-hidden`}>
                                    {/* A failed scoring job shows why, not an empty ring. */}
                                    {/* The column is ~70px, so only the label sits here; the reason
                                        itself goes under the candidate's name, where aiSummary would be. */}
                                    {scoringBlocked ? (
                                        <span className="inline-block text-[0.65rem] font-bold leading-snug text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5" title={app.atsFailureReason}>
                                            {/not look like a resume/i.test(app.atsFailureReason) ? 'Not a resume' : 'Not scored'}
                                        </span>
                                    ) : (
                                        // The computed score as a ring coloured by its band. app.atsScore is the same number and is the sort
                                        // key (see the column header above); it is drawn in slate only for a legacy score.
                                        <HeadlineScore source={scores} legacyScore={app.atsScore} variant="stacked" empty={<span className="text-slate-300 text-xs">—</span>} />
                                    )}
                                </td>
                                {/* Under the rubric engine these two numbers are the critical-signal
                                    score and the share of essentials evidenced; only legacy scores
                                    are genuinely skill-match / consistency-check. Named for what
                                    they measure so "HR: 0%" is never read as "failed HR". */}
                                <td className={`${TD} text-[0.7rem] font-semibold text-slate-600 leading-snug`}>
                                    {scores.technical ? (
                                        scores.engine === 'advanced' ? (
                                            <>
                                                <div title="How well this candidate hit the signals that matter most for this role">Key signals: {scores.technical.score ?? '—'}%</div>
                                                <div className="mt-0.5 text-slate-400" title="Share of the role's essential requirements that could be evidenced from this resume">Essentials: {scores.hr?.score ?? '—'}%</div>
                                            </>
                                        ) : (
                                            <>
                                                <div>Tech: {scores.technical.score}%</div>
                                                <div className="mt-0.5 text-slate-400">HR: {scores.hr?.score ?? '—'}%</div>
                                            </>
                                        )
                                    ) : <span className="text-slate-400 font-normal">Pending</span>}
                                </td>
                                <td className={`${TD} text-xs text-slate-600`}>{app.totalExperience != null ? `${app.totalExperience} yrs` : '—'}</td>
                                {/* The count carries the story; the pills say which. Capped so the
                                    cell height stays predictable — the full list is on the card. */}
                                <td className={TD}>
                                    {(matched.length + missing.length) > 0 && (
                                        <div className={`text-[0.62rem] font-bold mb-1 ${
                                            matched.length === 0 ? 'text-red-600' : missing.length === 0 ? 'text-emerald-700' : 'text-slate-500'
                                        }`}>
                                            {matched.length}/{matched.length + missing.length} required
                                        </div>
                                    )}
                                    <div className="flex flex-wrap gap-1">
                                        {shownSkills.map(([s, ok], i) => (
                                            <span
                                                key={`${ok ? 'm' : 'x'}${i}`}
                                                title={s}
                                                className={`inline-block max-w-full truncate px-1.5 py-0.5 rounded text-[0.62rem] font-semibold border ${
                                                    ok ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-600 border-red-200 line-through'
                                                }`}
                                            >{s}</span>
                                        ))}
                                        {hidden > 0 && <span className="inline-block px-1 py-0.5 text-[0.62rem] font-semibold text-slate-400">+{hidden}</span>}
                                    </div>
                                </td>
                                <td className={`${TD} text-xs text-slate-500 break-words`}>{app.noticePeriod || '—'}</td>
                                <td className={`${TD} [&>span]:whitespace-normal [&>span]:max-w-full`}><PipelineStatusTag application={app} /></td>
                                <td className={`${TD} text-xs text-slate-400`}>{formatISTDate(app.createdAt)}</td>
                                <td className={`${TD} text-right`} onClick={(e) => e.stopPropagation()}>
                                    <button
                                        className="px-2 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-600 text-xs font-bold transition-colors cursor-pointer"
                                        onClick={() => open(app.id)}
                                    >Review</button>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
