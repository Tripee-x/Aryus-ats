import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import AdminSidebar from '../../components/ats/AdminSidebar';
import CompanySidebar from '../../components/company/CompanySidebar';
import apiClient from '../../api/apiClient';
import { startPolling } from '../../utils/polling';
import LoadError from '../../components/common/LoadError';
import { compilePollStep } from './compileJobStatus';
import { ruleWeightNote } from './ruleWeightNote';
import {
    TIER_LABELS, tierOfRule, INTERVIEW_PROBE_PREFIX, probeQuestionOf, isYearsRule, yearsCriterionText,
} from '../../components/ats/atsDisplay';
import {
    ArrowLeft, Sparkles, Lock, LockOpen, AlertTriangle, CheckCircle2, Loader2,
    Scale, ListChecks, Eye, EyeOff, ShieldAlert, RefreshCw, HelpCircle, Info,
} from 'lucide-react';

/**
 * WHERE A HUMAN DECIDES HOW CANDIDATES ARE JUDGED.
 *
 * The engine reads the job description, proposes a checklist of rules and the
 * weight each one carries, and names the questions the description left open.
 * A recruiter answers those, moves the weights, drops rules that do not matter,
 * and finalises. Nothing is scored until they do — freezing is the act that
 * authorises this rubric to judge people.
 */

// The words are the report's and the recruiter card's (displayVocabulary.js TIER_LABELS, mirrored in
// atsDisplay.js and drift-tested), so a rule reads the same here as in the PDF: Core signal / Essential /
// Hard requirement / Risk check / Interview probe. Colour is keyed on the tier, never on a word.
const TIER_CLS = {
    p0: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    baseline: 'bg-slate-100 text-slate-600 border-slate-200',
    hard_filter: 'bg-rose-50 text-rose-700 border-rose-200',
    red_flag: 'bg-rose-50 text-rose-700 border-rose-200',
    interview_probe: 'bg-sky-50 text-sky-700 border-sky-200',
};
const typeMeta = (t) => {
    const tier = tierOfRule({ type: t });
    return { label: TIER_LABELS[tier], cls: TIER_CLS[tier] };
};

// Fallbacks only — the rubric payload carries penaltyLimits from the server's own
// constants (rubricCompiler.MAX_RED_FLAG_PENALTY, scoreModel.MAX_TOTAL_RED_FLAG_PENALTY).
const FALLBACK_PENALTY_LIMITS = { perFlag: 15, total: 25 };

const FIELD_LABELS = {
    work_experience: 'Work experience',
    education: 'Education',
    skills: 'Skills',
    projects: 'Projects',
    certifications: 'Certifications',
};
const fieldLabel = (f) => FIELD_LABELS[f] || String(f || '').replace(/_/g, ' ');

// The reading stances the independent compiles use (server: compileLenses.js).
// Named here because "literalist, equivalence" in a warning is only meaningful to
// someone who has read that file.
const LENS_LABELS = {
    literalist: 'strict literalist',
    equivalence: 'equivalence-aware',
    risk: 'risk-first',
};
const lensLabel = (k) => LENS_LABELS[k] || String(k || '').replace(/_/g, ' ');

const card = 'bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)]';

// The signed-in user's role, as the rest of the client reads it (for example
// AdminSidebar): the user object stored at login.
const currentRole = () => {
    try {
        return JSON.parse(localStorage.getItem('user') || '{}')?.role || '';
    } catch {
        return '';
    }
};

export default function ScreeningRubricPage() {
    const { id: jobId } = useParams();
    const navigate = useNavigate();
    // One screen, two portals. The rubric is the hiring manager's to shape, and
    // the hiring manager lives in the company portal — so the same page mounts
    // under /company/jobs/:id/rubric with that portal's sidebar and back-link.
    const { pathname } = useLocation();
    const portal = pathname.startsWith('/company') ? 'company' : 'admin';
    const Sidebar = portal === 'company' ? CompanySidebar : AdminSidebar;
    const sidebarWidth = portal === 'company' ? 'ml-[240px]' : 'ml-[220px]';
    // A recruiter reads this screen and shapes nothing on it: the
    // server admits them to reading the rubric and refuses compile, rules and
    // freeze, so the controls that call those are not shown to them either.
    const isReadOnly = currentRole() === 'recruiter';
    // The job's edit page is not theirs either, so "back" goes to the jobs list.
    const jobHref = portal === 'company'
        ? `/company/jobs/${jobId}/edit`
        : (isReadOnly ? '/admin/jobs' : `/admin/jobs/${jobId}/edit`);

    const [job, setJob] = useState(null);
    const [rubric, setRubric] = useState(null);
    // Four-fifths analysis over recruiter-supplied cohorts. Loaded once the
    // rubric is frozen (there are no scores to compare before that).
    const [adverseImpact, setAdverseImpact] = useState(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState('');
    const [toast, setToast] = useState(null);

    // Recruiter inputs for the next compile
    const [gapAnswers, setGapAnswers] = useState({});
    const [priorities, setPriorities] = useState('');

    // Local weight/status edits, applied only when the recruiter saves
    const [edits, setEdits] = useState({});
    const [preview, setPreview] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [acknowledged, setAcknowledged] = useState(false);
    // Separate from `acknowledged` above: that one is about the flagged checks, this
    // one is about how many independent reads of the JD the checklist rests on. Two
    // different things to have been told, so two boxes.
    const [acknowledgedConsensus, setAcknowledgedConsensus] = useState(false);
    const [overrideReason, setOverrideReason] = useState('');
    const [freezeError, setFreezeError] = useState('');
    // The server's error code and structured detail for the freeze failure —
    // PROXY_BLOCKED names the rules and offers no override; the hard-filter
    // budget error offers one with a reason.
    const [freezeBlock, setFreezeBlock] = useState(null);

    // Compile runs 4 model calls back to back (~25-30s typical) while the
    // recruiter watches this screen, so a bare spinner reads as hung past a
    // few seconds. Tick a clock and step through what's actually happening.
    const [compileElapsed, setCompileElapsed] = useState(0);
    // Set while the compile job sits at paused_billing: the stage
    // label would otherwise keep ticking through steps that are not happening.
    const [compilePaused, setCompilePaused] = useState('');
    const compileTimer = useRef(null);
    const stopCompilePoll = useRef(() => {});
    useEffect(() => () => stopCompilePoll.current(), []);
    useEffect(() => {
        if (busy === 'compile') {
            setCompileElapsed(0);
            compileTimer.current = setInterval(() => setCompileElapsed((s) => s + 1), 1000);
        } else if (compileTimer.current) {
            clearInterval(compileTimer.current);
            compileTimer.current = null;
        }
        return () => { if (compileTimer.current) clearInterval(compileTimer.current); };
    }, [busy]);

    const compileStage = (elapsed) => {
        if (elapsed < 10) return 'Reading the job description…';
        if (elapsed < 20) return 'Drafting the checklist…';
        return 'Cross-checking the draft against itself…';
    };

    const flash = (msg, type = 'ok') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 4200);
    };

    const load = useCallback(async () => {
        setLoadError('');
        try {
            const [jobRes, rubricRes] = await Promise.all([
                apiClient.get(`/jobs/${jobId}`),
                apiClient.get(`/screening/jobs/${jobId}/rubric`),
            ]);
            setJob(jobRes.data?.job || jobRes.data);
            setRubric(rubricRes.data?.rubric || null);
            setEdits({});
        } catch (err) {
            setLoadError(err.response?.data?.error || 'This rubric could not be loaded.');
        } finally {
            setLoading(false);
        }
    }, [jobId]);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        // Adverse impact stays with the rubric roles on the server; a recruiter is not asked for it.
        if (!jobId || isReadOnly || rubric?.status !== 'frozen') { setAdverseImpact(null); return; }
        let cancelled = false;
        apiClient.get(`/screening/jobs/${jobId}/adverse-impact`)
            .then(({ data }) => { if (!cancelled) setAdverseImpact(data); })
            .catch(() => { if (!cancelled) setAdverseImpact(null); });
        return () => { cancelled = true; };
    }, [jobId, isReadOnly, rubric?.status]);

    const coverage = rubric?.coverage || {};
    // How many independent reads of the job description this checklist was
    // reconciled from, flattened by the server (screeningRunner.consensusSummary)
    // so nothing here parses the raw report.
    const consensus = rubric?.consensus || null;
    const consensusDegraded = Boolean(consensus?.degraded);
    // Degraded has two causes and they read differently: reads that were asked for
    // and failed, versus fewer than two being asked for at all (one compile is
    // configurable). Nothing was lost in the second case, so nothing is claimed.
    const readsLost = Math.max(0, (consensus?.compilesRequested ?? 0) - (consensus?.compiles ?? 0));
    const isFrozen = rubric?.status === 'frozen';
    // Nothing on the checklist can be changed: it is live, or this viewer only reads it.
    const locked = isFrozen || isReadOnly;
    // Assembled here rather than branched inline: the two causes of degraded and
    // the draft/live split otherwise nest into six ternaries inside the markup.
    // Only a rubric that LOST reads can get them back by rebuilding — one that only
    // ever asked for one read would rebuild into the same thing.
    const consensusNote = !consensusDegraded ? '' : [
        readsLost > 0
            ? `${readsLost} of the ${consensus.compilesRequested} reads did not finish, so agreement was measured across ${consensus.compiles === 1 ? 'the single read that did' : `the ${consensus.compiles} that did`}.`
            : 'There was no second read to measure agreement against.',
        'A check only one read proposed is in this list as if every read had agreed on it.',
        isFrozen
            ? 'Candidates are already being scored against it, so it is worth reading these against the description.'
            : readsLost > 0
                ? 'Read these against the description yourself before finalising, or rebuild the checklist to get the missing reads back.'
                : 'Read these against the description yourself before finalising.',
    ].join(' ');
    const rules = useMemo(
        // Interview probes are unscored questions, so they close the list rather than sit among the
        // rules (weight 0 would otherwise interleave them with the risk checks).
        () => [...(rubric?.rules || [])].sort((a, b) => (
            (a.type === 'interview_probe') - (b.type === 'interview_probe') || (b.weight || 0) - (a.weight || 0)
        )),
        [rubric]
    );

    // How the three independent rubric builds voted on making each check
    // mandatory. Lives in the frozen DSL rather than on the rule row, so it is
    // matched back by rule id. A check one build called non-negotiable and the
    // other two did not is exactly the call a person should make, not a majority
    // vote — see rubricConsensus.js.
    const mandatoryVotes = useMemo(() => {
        const dsl = rubric?.rubricDsl?.rubric_dsl?.rules || rubric?.rubricDsl?.rules || [];
        return new Map(
            dsl.filter((r) => r?.hard_filter_votes).map((r) => [r.rule_id, r.hard_filter_votes])
        );
    }, [rubric]);

    // Why a rule was auto-disabled (no JD line cited, or the cited line is not in
    // this description — knockouts.js's disableUntraceable). Lives in the frozen
    // DSL rather than on the rule row, matched back by rule id like mandatoryVotes.
    const disabledReasons = useMemo(() => {
        const dsl = rubric?.rubricDsl?.rubric_dsl?.rules || rubric?.rubricDsl?.rules || [];
        return new Map(
            dsl.filter((r) => r?.disabled_reason).map((r) => [r.rule_id, r.disabled_reason])
        );
    }, [rubric]);

    // The compile post-step's labels on a rule (jd_line_shared, weight_shared_from, weight_capped_from), matched back by rule id like
    // mandatoryVotes; the read-only line under the rule says why its weight is what it is (ruleWeightNote.js).
    const dslRuleById = useMemo(() => {
        const dsl = rubric?.rubricDsl?.rubric_dsl?.rules || rubric?.rubricDsl?.rules || [];
        return new Map(dsl.filter((r) => r?.rule_id).map((r) => [r.rule_id, r]));
    }, [rubric]);
    const ruleLabelById = (id) => {
        const r = dslRuleById.get(id);
        return (r && (r.label || r.description)) || id;
    };

    // Years-of-experience rules, matched back by rule id from the DSL predicate like mandatoryVotes. A
    // years requirement is Met or Not met, never partial, so a rule compiled under an
    // older rule is shown without the "PARTIAL if" clause its stored text may still carry.
    const yearsRuleIds = useMemo(() => {
        const dsl = rubric?.rubricDsl?.rubric_dsl?.rules || rubric?.rubricDsl?.rules || [];
        return new Set(dsl.filter(isYearsRule).map((r) => r.rule_id));
    }, [rubric]);

    const effective = (rule) => ({
        weight: edits[rule.ruleId]?.weight ?? rule.weight ?? 0,
        status: edits[rule.ruleId]?.status ?? rule.status ?? 'active',
        hardFilter: edits[rule.ruleId]?.hardFilter ?? Boolean(rule.hardFilter),
        // Risk checks only: points off when the resume shows the pattern.
        scorePenalty: edits[rule.ruleId]?.scorePenalty ?? rule.scorePenalty ?? 0,
    });
    const isRiskCheck = (rule) => rule.type === 'red_flag';
    const MAX_RISK_PENALTY = rubric?.penaltyLimits?.perFlag ?? FALLBACK_PENALTY_LIMITS.perFlag;
    const MAX_TOTAL_RISK_PENALTY = rubric?.penaltyLimits?.total ?? FALLBACK_PENALTY_LIMITS.total;
    const riskCheckCount = rules.filter((r) => isRiskCheck(r) && effective(r).status === 'active').length;

    // The engine scores earned/totalWeight (services/screening/scoreModel.js), so a
    // weight only means anything relative to the others — the raw number a recruiter
    // types is not a percentage, and the pool does not have to add to 100. What DOES
    // answer "how much does this count?" is each rule's share of the scored total,
    // so that is what is shown beside every weight, recomputed as they edit.
    const scoredRules = rules.filter((r) => {
        const e = effective(r);
        return e.status === 'active' && !e.hardFilter && (r.type === 'p0' || r.type === 'baseline');
    });
    const scoredCount = scoredRules.length;
    const liveTotal = scoredRules.reduce((sum, r) => sum + Number(effective(r).weight || 0), 0);
    const shareOf = (rule) => (liveTotal > 0 ? Math.round((Number(effective(rule).weight || 0) / liveTotal) * 100) : 0);

    const dirty = Object.keys(edits).length > 0;

    const setEdit = (ruleId, patch) =>
        setEdits((cur) => ({ ...cur, [ruleId]: { ...(cur[ruleId] || {}), ...patch } }));

    // ── Actions ───────────────────────────────────────────────────────────────

    // force is the explicit "Rebuild from scratch". Without it the server reuses
    // the latest rubric when the JD, answers and priorities are unchanged, and a
    // compile already running for this job is the one polled.
    const compile = async (force = false) => {
        setBusy('compile');
        setCompilePaused('');
        setFreezeError('');
        try {
            const answers = Object.entries(gapAnswers)
                .filter(([, a]) => String(a || '').trim())
                .map(([question, answer]) => ({ question, answer }));
            // Compile runs in the background (a durable
            // ScoringJob, services/jobs/scoringQueue.js) instead of inside this
            // request, so the screen starts the job then polls it to
            // completion rather than getting the rubric back in the response.
            const { data: started } = await apiClient.post(`/screening/jobs/${jobId}/rubric/compile`, {
                force: force === true, gapAnswers: answers, recruiterEdits: priorities,
            });
            // A billing pause keeps polling: the queue resumes the
            // job after a top-up. Only done or failed ends the loop.
            // Leaving the page ends it too; the job itself goes on.
            const step = await new Promise((resolve, reject) => {
                let misses = 0;
                stopCompilePoll.current = startPolling(async () => {
                    try {
                        const { data: job } = await apiClient.get(`/screening/compile-jobs/${started.compileJobId}`);
                        misses = 0;
                        const current = compilePollStep(job);
                        setCompilePaused(current.paused ? current.message : '');
                        if (current.next === 'poll') return true;
                        stopCompilePoll.current();
                        resolve(current);
                        return true;
                    } catch (err) {
                        // A server or connection fault often passes; a refusal does not.
                        misses += 1;
                        if (misses === 5 || (err.response && err.response.status < 500)) { stopCompilePoll.current(); reject(err); }
                        return false;
                    }
                }, 2000);
            });
            if (step.next === 'failed') throw Object.assign(new Error(step.error), { response: { data: { error: step.error } } });
            const { data } = await apiClient.get(`/screening/jobs/${jobId}/rubric`);
            setRubric(data.rubric);
            setEdits({});
            if (step.reused) {
                // Nothing to re-acknowledge: this is the same rubric as before.
                flash(`Nothing changed since v${data.rubric?.version} (same description, answers and priorities), so it was kept. Use "Rebuild from scratch" for a fresh build.`);
            } else {
                // A new compile is a new set of reads, so the acknowledgement of the
                // OLD one cannot carry over — otherwise a box ticked for a 1-of-3
                // rubric silently pre-authorises the next one.
                setAcknowledgedConsensus(false);
                flash(`Rubric v${data.rubric?.version} generated. Review the weights, then finalise.`);
            }
        } catch (err) {
            flash(err.response?.data?.error || 'Could not generate the rubric.', 'error');
        } finally {
            setCompilePaused('');
            setBusy('');
        }
    };

    const saveWeights = async (confirmWeightChange = false) => {
        setBusy('save');
        try {
            const ruleUpdates = Object.entries(edits).map(([ruleId, patch]) => ({ ruleId, ...patch }));
            const { data } = await apiClient.patch(`/screening/jobs/${jobId}/rubric/rules`, {
                ruleUpdates,
                confirmWeightChange,
            });
            if (data.requiresConfirmation) {
                setPreview(data.weightPreview);
            } else {
                setRubric(data.rubric);
                setEdits({});
                setPreview(null);
                // A refused freeze described the checklist as it was. The
                // checklist just changed, so the refusal no longer describes
                // anything — left up, it reads as "still blocked" after the
                // recruiter has done exactly what it asked.
                setFreezeError('');
                setFreezeBlock(null);
                flash('Rubric updated.');
            }
        } catch (err) {
            flash(err.response?.data?.error || 'Could not save these changes.', 'error');
        } finally {
            setBusy('');
        }
    };

    const freeze = async (overrideHardFilterCap = false, acceptCoverageGaps = false) => {
        setBusy('freeze');
        setFreezeError('');
        setFreezeBlock(null);
        try {
            const { data } = await apiClient.post(`/screening/jobs/${jobId}/rubric/freeze`, {
                acknowledgedProxies: acknowledged,
                acknowledgedDegradedConsensus: acknowledgedConsensus,
                overrideHardFilterCap,
                overrideReason,
                // Only ever true from the "Finalise anyway" button under the named gaps.
                acknowledgedCoverageGaps: acceptCoverageGaps,
            });
            setRubric(data.rubric);
            const count = (n) => `${n} waiting candidate${n === 1 ? '' : 's'}`;
            flash([
                'Rubric finalised.',
                data.scoringStarted > 0 && `Scoring ${count(data.scoringStarted)}.`,
                data.notScored > 0 && `${count(data.notScored)} not scored. ${data.message || ''}`.trim(),
                !data.scoringStarted && !data.notScored && 'New applicants will be scored against it.',
            ].filter(Boolean).join(' '), data.notScored > 0 ? 'error' : 'ok');
        } catch (err) {
            setFreezeError(err.response?.data?.error || 'Could not finalise this rubric.');
            if (err.response?.data?.code === 'PROXY_BLOCKED') {
                setFreezeBlock(err.response.data.details || { ruleIds: [] });
            }
            // The job description requires things no rule checks. The message names them;
            // a person can accept that, and it is recorded against their name.
            if (err.response?.data?.code === 'JD_COVERAGE_GAPS') {
                setFreezeBlock(err.response.data.details || { gaps: [] });
            }
        } finally {
            setBusy('');
        }
    };

    // ── Render ────────────────────────────────────────────────────────────────

    if (loading) {
        return (
            <div className="flex min-h-screen bg-slate-50">
                <Sidebar />
                <main className={`${sidebarWidth} flex-1 p-8 flex items-center justify-center`}>
                    <Loader2 className="animate-spin text-slate-300" size={30} />
                </main>
            </div>
        );
    }

    return (
        <div className="flex min-h-screen bg-slate-50">
            <Sidebar />
            <main className={`${sidebarWidth} flex-1 p-8 max-w-[1400px]`}>

                {toast && (
                    <div className={`fixed top-5 right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl shadow-lg text-sm font-semibold border ${
                        toast.type === 'error'
                            ? 'bg-red-50 text-red-700 border-red-200'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}>
                        {toast.type === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
                        {toast.msg}
                    </div>
                )}

                {/* ── Header ── */}
                <button
                    onClick={() => navigate(jobHref)}
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 mb-4"
                >
                    <ArrowLeft size={14} /> Back to job
                </button>

                <div className="flex items-start justify-between mb-7 gap-6">
                    <div className="min-w-0">
                        <h1 className="text-2xl font-black text-slate-900 tracking-tight">Screening rubric</h1>
                        <p className="text-sm text-slate-500 mt-1">
                            {job?.title
                                ? <>How candidates for <span className="font-semibold text-slate-700">{job.title}</span> are judged.{isReadOnly ? '' : ' You decide what counts and how much.'}</>
                                : `How candidates for this role are judged.${isReadOnly ? '' : ' You decide what counts and how much.'}`}
                        </p>
                    </div>
                    {rubric && (
                        <div className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-bold whitespace-nowrap ${
                            isFrozen
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}>
                            {isFrozen ? <Lock size={14} /> : <LockOpen size={14} />}
                            {isFrozen ? `Live · v${rubric.version}` : `Draft · v${rubric.version}`}
                        </div>
                    )}
                </div>

                {/* ── Empty state ── */}
                {loadError && <LoadError message={loadError} onRetry={() => { setLoading(true); load(); }} />}
                {!rubric && !loadError && (
                    <div className={`${card} p-10 text-center`}>
                        <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto mb-4">
                            <Sparkles size={22} />
                        </div>
                        <h2 className="text-lg font-black text-slate-900">No rubric for this role yet</h2>
                        {isReadOnly ? (
                            <p className="text-sm text-slate-500 mt-1.5 max-w-lg mx-auto">
                                Nobody has set one up yet. The hiring team generates it from the job description, and
                                no candidate is scored until they finalise it.
                            </p>
                        ) : (<>
                        <p className="text-sm text-slate-500 mt-1.5 max-w-lg mx-auto">
                            Generate a checklist from the job description. You will be able to change every weight
                            and drop anything that does not matter before it judges a single candidate.
                        </p>
                        <button
                            onClick={() => compile(false)}
                            disabled={busy === 'compile'}
                            className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-60"
                        >
                            {busy === 'compile' ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                            {busy === 'compile' ? (compilePaused ? 'Paused: AI balance' : compileStage(compileElapsed)) : 'Generate from job description'}
                        </button>
                        {busy === 'compile' && (compilePaused ? (
                            <p className="mt-2.5 text-xs text-amber-700">{compilePaused}</p>
                        ) : (
                            <p className="mt-2.5 text-xs text-slate-400">
                                Usually takes about 30 seconds · {compileElapsed}s so far
                            </p>
                        ))}
                        </>)}
                    </div>
                )}

                {rubric && (
                    <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-6 items-start">

                        {/* ══ LEFT COLUMN ══ */}
                        <div className="flex flex-col gap-6 min-w-0">

                            {/* ── Step 1: what matters ── (inputs to a rebuild, so not for a reader) */}
                            {!isReadOnly && (
                            <section className={card}>
                                <div className="px-6 pt-5 pb-4 border-b border-slate-100">
                                    <div className="flex items-center gap-2">
                                        <HelpCircle size={16} className="text-indigo-600" />
                                        <h2 className="text-sm font-black text-slate-900">What matters most for this role?</h2>
                                    </div>
                                    <p className="text-xs text-slate-500 mt-1">
                                        These are the things the job description left open. Answer them and the checklist is
                                        rebuilt around your answers instead of the model&apos;s guesses.
                                    </p>
                                </div>

                                <div className="p-6 flex flex-col gap-5">
                                    {(coverage.gapQuestions || []).length === 0 && (
                                        <p className="text-sm text-slate-400">
                                            The description was specific enough that nothing was left open.
                                        </p>
                                    )}

                                    {(coverage.gapQuestions || []).map((q, i) => (
                                        <div key={i}>
                                            <div className="flex items-start gap-2 mb-2">
                                                <p className="text-sm font-semibold text-slate-800 flex-1">{q.question}</p>
                                                {q.impacts && (
                                                    <span className={`px-2 py-0.5 rounded-md text-[0.62rem] font-bold uppercase tracking-wide border whitespace-nowrap ${typeMeta(q.impacts).cls}`}>
                                                        {typeMeta(q.impacts).label}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                                {(q.options || []).map((opt) => {
                                                    const active = gapAnswers[q.question] === opt;
                                                    return (
                                                        <button
                                                            key={opt}
                                                            onClick={() => setGapAnswers((c) => ({ ...c, [q.question]: active ? '' : opt }))}
                                                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                                                                active
                                                                    ? 'bg-indigo-600 text-white border-indigo-600'
                                                                    : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'
                                                            }`}
                                                        >
                                                            {opt}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    ))}

                                    <div>
                                        <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">
                                            Anything else that should carry weight
                                        </label>
                                        <textarea aria-label="Anything else that should carry weight"
                                            value={priorities}
                                            onChange={(e) => setPriorities(e.target.value)}
                                            rows={3}
                                            placeholder="e.g. Hands-on delivery matters more than team size. Do not treat an MBA as a requirement."
                                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-700 placeholder:text-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-100 focus:border-indigo-300"
                                        />
                                    </div>

                                    <div className="self-start flex flex-wrap items-center gap-3">
                                        <button
                                            onClick={() => compile(false)}
                                            disabled={busy === 'compile'}
                                            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-bold hover:bg-slate-800 disabled:opacity-60"
                                        >
                                            {busy === 'compile' ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                                            {busy === 'compile' ? (compilePaused ? 'Paused: AI balance' : compileStage(compileElapsed)) : 'Rebuild checklist with these answers'}
                                        </button>
                                        {busy !== 'compile' && (
                                            <button
                                                type="button"
                                                onClick={() => compile(true)}
                                                title="Build a new version even if nothing above changed. This makes new AI calls."
                                                className="text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-slate-800"
                                            >
                                                Rebuild from scratch
                                            </button>
                                        )}
                                    </div>
                                    {busy === 'compile' && (compilePaused ? (
                                        <p className="text-xs text-amber-700 -mt-2">{compilePaused}</p>
                                    ) : (
                                        <p className="text-xs text-slate-400 -mt-2">
                                            Usually takes about 30 seconds · {compileElapsed}s so far
                                        </p>
                                    ))}
                                    {isFrozen && (
                                        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 -mt-2">
                                            This rubric is live. Rebuilding creates a new draft — candidates keep being scored
                                            on the current one until you finalise the new version.
                                        </p>
                                    )}
                                </div>
                            </section>
                            )}

                            {/* ── Step 2: the checklist ── */}
                            <section className={card}>
                                <div className="px-6 pt-5 pb-4 border-b border-slate-100 flex items-center justify-between gap-4">
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <ListChecks size={16} className="text-indigo-600" />
                                            <h2 className="text-sm font-black text-slate-900">The checklist</h2>
                                        </div>
                                        <p className="text-xs text-slate-500 mt-1">
                                            Every candidate is scored against these. A weight only counts relative to the
                                            others, so the share beside it is what actually moves a score. Set a weight to 0
                                            and the check is ignored entirely — not shown to the model, not on the summary.
                                        </p>
                                        {riskCheckCount > 0 && (
                                            <p className="text-xs text-slate-500 mt-1">
                                                Risk checks work the other way: each costs the points you set (up to {MAX_RISK_PENALTY})
                                                when the resume actually shows the pattern, {MAX_TOTAL_RISK_PENALTY} at most between them —
                                                and never rejects on its own.
                                            </p>
                                        )}
                                    </div>
                                    <div className="text-right whitespace-nowrap">
                                        <p className="text-[0.62rem] font-bold uppercase tracking-wider text-slate-400">Scored checks</p>
                                        <p className="text-xl font-black leading-none text-slate-900">{scoredCount}</p>
                                    </div>
                                </div>

                                {/* ── How many reads this checklist rests on ──
                                    The checklist is reconciled from several independent reads of the
                                    description, and a rule is supposed to survive because more than
                                    one of them asked for it. When reads are lost the quorum drops to
                                    whatever is left, so a rule ONE read proposed enters the checklist
                                    looking identical to a rule all of them agreed on. Said here,
                                    above the rules it applies to. */}
                                {consensusDegraded && (
                                    <div className="mx-6 mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200">
                                        <div className="flex items-center gap-2 mb-1.5">
                                            <AlertTriangle size={14} className="text-amber-700 flex-shrink-0" />
                                            <p className="text-xs font-black text-amber-900">
                                                {readsLost > 0
                                                    ? `Built from ${consensus.compiles} of ${consensus.compilesRequested} independent reads of the job description`
                                                    : `Built from ${consensus.compiles === 1 ? 'a single read' : `only ${consensus.compiles} reads`} of the job description`}
                                            </p>
                                        </div>
                                        <p className="text-xs text-amber-800 leading-relaxed">{consensusNote}</p>
                                        {consensus.lenses.length > 0 && (
                                            <p className="text-xs text-amber-800 mt-2 leading-relaxed">
                                                Reads that finished: {consensus.lenses.map(lensLabel).join(', ')}.
                                                {consensus.agreementScore !== null && ` Agreement across the checks kept: ${consensus.agreementScore}%.`}
                                            </p>
                                        )}
                                        {/* Empty whenever the surviving reads number one or two: quorum is
                                            a majority of the SURVIVORS, so at one or two nothing can fail it
                                            (rubricConsensus.js drops the floor deliberately — degradation
                                            must loosen, never tighten). Shown when it is not empty. */}
                                        {consensus.droppedClaims.length > 0 && (
                                            <>
                                                <p className="text-xs font-bold text-amber-900 mt-3">
                                                    Asked for by one read and dropped for want of agreement
                                                    ({consensus.droppedClaims.length}):
                                                </p>
                                                <ul className="mt-1.5 flex flex-col gap-1">
                                                    {consensus.droppedClaims.map((c, i) => (
                                                        <li key={i} className="text-xs text-amber-800 leading-relaxed">
                                                            &middot; {c.claim}
                                                            {c.type && <span className="text-amber-600"> ({typeMeta(c.type).label.toLowerCase()})</span>}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </>
                                        )}
                                    </div>
                                )}

                                <div className="divide-y divide-slate-100">
                                    {rules.map((rule) => {
                                        const e = effective(rule);
                                        const off = e.status !== 'active';
                                        // A probe is a question for the interviewer, never a scored rule.
                                        const isProbe = tierOfRule(rule) === 'interview_probe';
                                        return (
                                            <div key={rule.ruleId} className={`px-6 py-4 ${off ? 'bg-slate-50/60' : ''}`}>
                                                <div className="flex items-start gap-4">
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                                                            {/* One badge per rule, in the report's words. A hard requirement is
                                                                the badge itself (and, until finalised, the switch back to a scored
                                                                Essential), so no second "Mandatory" chip repeats it. */}
                                                            {e.hardFilter && !isProbe ? (
                                                                <button
                                                                    disabled={locked}
                                                                    onClick={() => setEdit(rule.ruleId, { hardFilter: false })}
                                                                    title={locked ? `${TIER_LABELS.hard_filter} — a miss cuts only this rule's marks; the recruiter decides` : `${TIER_LABELS.hard_filter} — click to make it a scored Essential instead`}
                                                                    className={`px-2 py-0.5 rounded-md text-[0.62rem] font-bold uppercase tracking-wide border disabled:cursor-default ${TIER_CLS.hard_filter}`}
                                                                >
                                                                    {TIER_LABELS.hard_filter}
                                                                </button>
                                                            ) : (
                                                                <span className={`px-2 py-0.5 rounded-md text-[0.62rem] font-bold uppercase tracking-wide border ${typeMeta(rule.type).cls}`}>
                                                                    {typeMeta(rule.type).label}
                                                                </span>
                                                            )}
                                                            {rule.fieldTarget && (
                                                                <span className="text-[0.68rem] text-slate-400 font-medium">
                                                                    reads {fieldLabel(rule.fieldTarget)}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <p className={`text-sm leading-relaxed ${off ? 'text-slate-400 line-through' : 'text-slate-700'}`}>
                                                            {isProbe
                                                                ? (probeQuestionOf(rule) || rule.description)
                                                                : yearsCriterionText(rule.description, yearsRuleIds.has(rule.ruleId))}
                                                        </p>
                                                        {(() => {
                                                            const v = mandatoryVotes.get(rule.ruleId);
                                                            if (!v || !v.of) return null;
                                                            if (e.hardFilter) return null;
                                                            if (!v.for) return null;
                                                            return (
                                                                <p className="text-[0.7rem] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-2 leading-relaxed">
                                                                    {v.for} of {v.of} reads called this non-negotiable — it is scored, not a hard requirement.
                                                                    {!locked && (
                                                                        <button
                                                                            onClick={() => setEdit(rule.ruleId, { hardFilter: true })}
                                                                            className="ml-1.5 font-bold underline underline-offset-2 hover:text-amber-900"
                                                                        >
                                                                            Make it a hard requirement
                                                                        </button>
                                                                    )}
                                                                </p>
                                                            );
                                                        })()}
                                                        {!isProbe && !off && ruleWeightNote(dslRuleById.get(rule.ruleId), e.weight, ruleLabelById) && (
                                                            <p className="text-[0.7rem] text-slate-500 mt-1">{ruleWeightNote(dslRuleById.get(rule.ruleId), e.weight, ruleLabelById)}</p>
                                                        )}
                                                        {rule.status === 'disabled' && disabledReasons.get(rule.ruleId) && (
                                                            <p className="text-[0.7rem] text-amber-600 mt-0.5">{disabledReasons.get(rule.ruleId)} Enable it if it belongs in this role.</p>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-3 flex-shrink-0">
                                                        {isProbe ? (
                                                            // No weight, no share: the scorer never reads a probe (ruleScope.js), so a
                                                            // weight box here saved a number nothing used and "N% of score" promised
                                                            // an effect it does not have.
                                                            <div className="text-center w-24">
                                                                <p className="text-[0.66rem] font-bold text-sky-700 leading-tight">{INTERVIEW_PROBE_PREFIX.replace(/:$/, '')}</p>
                                                                <p className="text-[0.6rem] font-bold uppercase tracking-wider text-slate-400 mt-1">not scored</p>
                                                            </div>
                                                        ) : isRiskCheck(rule) ? (
                                                            // Not a weight. A risk check is outside the scored pool; what the
                                                            // recruiter sets here is the deduction the scorer applies when the
                                                            // flag verifies (scoreModel.js red-flag penalty). The weight box
                                                            // used to render here too, and saved a number nothing read.
                                                            <div className="text-center">
                                                                <input
                                                                    type="number"
                                                                    aria-label={`Points off for ${rule.description || 'this risk check'}`}
                                                                    min={0}
                                                                    max={MAX_RISK_PENALTY}
                                                                    disabled={locked || off}
                                                                    value={e.scorePenalty}
                                                                    onChange={(ev) => setEdit(rule.ruleId, {
                                                                        scorePenalty: Math.max(0, Math.min(MAX_RISK_PENALTY, Number(ev.target.value) || 0)),
                                                                    })}
                                                                    className="w-16 px-2 py-1.5 rounded-lg border border-rose-200 text-sm font-bold text-rose-800 text-center disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-100"
                                                                />
                                                                <p className="text-[0.6rem] font-bold uppercase tracking-wider text-slate-400 mt-1">
                                                                    {off ? 'points' : (e.scorePenalty > 0 ? `−${e.scorePenalty} pts if found` : 'review only')}
                                                                </p>
                                                            </div>
                                                        ) : !e.hardFilter && (
                                                            <div className="text-center">
                                                                <input
                                                                    type="number"
                                                                    aria-label={`Weight of ${rule.description || 'this check'}`}
                                                                    min={0}
                                                                    max={100}
                                                                    disabled={locked || off}
                                                                    value={e.weight}
                                                                    onChange={(ev) => setEdit(rule.ruleId, { weight: Number(ev.target.value) })}
                                                                    className="w-16 px-2 py-1.5 rounded-lg border border-slate-200 text-sm font-bold text-slate-800 text-center disabled:bg-slate-50 disabled:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
                                                                />
                                                                <p className={`text-[0.6rem] font-bold uppercase tracking-wider mt-1 ${!off && Number(e.weight) === 0 ? 'text-amber-600' : 'text-slate-400'}`}>
                                                                    {off ? 'weight' : Number(e.weight) === 0 ? 'ignored' : `${shareOf(rule)}% of score`}
                                                                </p>
                                                            </div>
                                                        )}
                                                        <button
                                                            disabled={locked}
                                                            onClick={() => setEdit(rule.ruleId, { status: off ? 'active' : 'disabled' })}
                                                            title={off ? 'Include this check' : 'Drop this check'}
                                                            className="w-9 h-9 rounded-lg border border-slate-200 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:border-slate-300 disabled:opacity-40"
                                                        >
                                                            {off ? <EyeOff size={15} /> : <Eye size={15} />}
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                {!locked && scoredCount > 0 && liveTotal <= 0 && (
                                    <div className="mx-6 mb-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 leading-relaxed">
                                        Every scored check is at weight 0. Nobody can be told apart — anyone who clears the
                                        hard requirements would score 100. Give at least one check a weight before finalising.
                                    </div>
                                )}

                                {!locked && (
                                    <div className="px-6 py-4 border-t border-slate-100 flex items-center gap-3">
                                        <button
                                            onClick={() => saveWeights(false)}
                                            disabled={!dirty || busy === 'save'}
                                            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-40"
                                        >
                                            {busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <Scale size={15} />}
                                            Save changes
                                        </button>
                                        {dirty && (
                                            <button
                                                onClick={() => setEdits({})}
                                                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
                                            >
                                                Discard
                                            </button>
                                        )}
                                    </div>
                                )}
                            </section>
                        </div>

                        {/* ══ RIGHT COLUMN ══ */}
                        <div className="flex flex-col gap-6">

                            {/* ── Finalise ── */}
                            <section className={`${card} p-6`}>
                                <div className="flex items-center gap-2 mb-1">
                                    {isFrozen ? <Lock size={15} className="text-emerald-600" /> : <LockOpen size={15} className="text-amber-600" />}
                                    <h2 className="text-sm font-black text-slate-900">
                                        {isFrozen ? 'Live and scoring' : 'Not scoring yet'}
                                    </h2>
                                </div>
                                <p className="text-xs text-slate-500 leading-relaxed">
                                    {isFrozen
                                        ? `Candidates for this role are being scored against this checklist.${isReadOnly ? '' : ' Rebuild it above to change anything.'}`
                                        : isReadOnly
                                            ? 'No candidate is scored until the hiring team finalises this. Anyone who has already applied is waiting until then.'
                                            : 'No candidate is scored until you finalise this. Anyone who has already applied is waiting and will be scored the moment you do.'}
                                </p>

                                {!locked && (
                                    <>
                                        {rubric.requiresAcknowledgment && (
                                            <label className="flex items-start gap-2 mt-4 p-3 rounded-xl bg-amber-50 border border-amber-200 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={acknowledged}
                                                    onChange={(e) => setAcknowledged(e.target.checked)}
                                                    className="mt-0.5"
                                                />
                                                <span className="text-xs text-amber-800 font-medium leading-relaxed">
                                                    I have read the flagged checks below and accept them.
                                                </span>
                                            </label>
                                        )}

                                        {consensusDegraded && (
                                            <label className="flex items-start gap-2 mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 cursor-pointer">
                                                <input
                                                    type="checkbox"
                                                    checked={acknowledgedConsensus}
                                                    onChange={(e) => setAcknowledgedConsensus(e.target.checked)}
                                                    className="mt-0.5"
                                                />
                                                <span className="text-xs text-amber-800 font-medium leading-relaxed">
                                                    I have read this checklist against the job description myself, knowing
                                                    fewer independent reads agreed on it than the engine asks for.
                                                </span>
                                            </label>
                                        )}

                                        {freezeError && (
                                            <div className="mt-4 p-3 rounded-xl bg-rose-50 border border-rose-200">
                                                <p className="text-xs text-rose-800 leading-relaxed whitespace-pre-line">{freezeError}</p>
                                                {freezeBlock && Array.isArray(freezeBlock.ruleIds) && freezeBlock.ruleIds.length > 0 && (
                                                    <ul className="mt-2 space-y-1">
                                                        {freezeBlock.ruleIds.map((id) => (
                                                            <li key={id} className="text-xs text-rose-900 font-mono">{id}</li>
                                                        ))}
                                                    </ul>
                                                )}
                                                {freezeBlock && Array.isArray(freezeBlock.gaps) && freezeBlock.gaps.length > 0 && (
                                                    <button
                                                        onClick={() => freeze(false, true)}
                                                        disabled={busy === 'freeze'}
                                                        className="mt-3 w-full px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-40"
                                                    >
                                                        Finalise anyway, without checking {freezeBlock.gaps.length === 1 ? 'this' : 'these'} (recorded against your name)
                                                    </button>
                                                )}
                                                {!freezeBlock && /hard filters/i.test(freezeError) && (
                                                    <div className="mt-3">
                                                        <input
                                                            value={overrideReason}
                                                            onChange={(e) => setOverrideReason(e.target.value)}
                                                            placeholder="Reason for keeping them all (recorded against your name)"
                                                            className="w-full px-3 py-2 rounded-lg border border-rose-200 text-xs"
                                                        />
                                                        <button
                                                            onClick={() => freeze(true)}
                                                            disabled={!overrideReason.trim() || busy === 'freeze'}
                                                            className="mt-2 w-full px-3 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-40"
                                                        >
                                                            Finalise anyway
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <button
                                            onClick={() => freeze(false)}
                                            disabled={busy === 'freeze' || dirty
                                                || (rubric.requiresAcknowledgment && !acknowledged)
                                                || (consensusDegraded && !acknowledgedConsensus)}
                                            className="mt-4 w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-40"
                                        >
                                            {busy === 'freeze' ? <Loader2 size={15} className="animate-spin" /> : <Lock size={15} />}
                                            Finalise &amp; start screening
                                        </button>
                                        {dirty && (
                                            <p className="text-[0.68rem] text-slate-400 mt-2 text-center">
                                                Save your weight changes first.
                                            </p>
                                        )}
                                    </>
                                )}
                            </section>

                            {/* ── What it reads ── */}
                            <section className={`${card} p-6`}>
                                <div className="flex items-center gap-2 mb-3">
                                    <Eye size={15} className="text-teal-600" />
                                    <h2 className="text-sm font-black text-slate-900">What it reads</h2>
                                </div>
                                <div className="flex flex-col gap-2.5">
                                    {(coverage.fieldCoverage?.sections || []).map((s) => (
                                        <div key={s.field}>
                                            <div className="flex items-center justify-between text-xs mb-1">
                                                <span className="font-semibold text-slate-700">{fieldLabel(s.field)}</span>
                                                <span className="text-slate-400 font-medium">{s.weightShare}% · {s.ruleCount} check{s.ruleCount === 1 ? '' : 's'}</span>
                                            </div>
                                            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                                                <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.min(100, s.weightShare || 0)}%` }} />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                {(coverage.fieldCoverage?.unread || []).length > 0 && (
                                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-4 leading-relaxed">
                                        Never opened: {coverage.fieldCoverage.unread.map(fieldLabel).join(', ')}. Nothing a
                                        candidate writes there can help or hurt them.
                                    </p>
                                )}
                            </section>

                            {/* ── What the JD left thin ── */}
                            {(coverage.jdSubstance?.isThin
                                || (coverage.jdSubstance?.unscreenable || []).length > 0
                                || (coverage.conflictingRequirements || []).length > 0
                                || coverage.signalsWithoutRules > 0) && (
                                <section className={`${card} p-6`}>
                                    <div className="flex items-center gap-2 mb-3">
                                        <Info size={15} className="text-amber-600" />
                                        <h2 className="text-sm font-black text-slate-900">Worth knowing</h2>
                                    </div>
                                    <ul className="flex flex-col gap-2.5 text-xs text-slate-600 leading-relaxed">
                                        {coverage.jdSubstance?.isThin && (
                                            <li>The job description states few requirements outright, so these checks were inferred rather than read off the page.</li>
                                        )}
                                        {coverage.signalsWithoutRules > 0 && (
                                            <li>{coverage.signalsWithoutRules} thing{coverage.signalsWithoutRules === 1 ? '' : 's'} the description asked for did not become a check.</li>
                                        )}
                                        {(coverage.jdSubstance?.unscreenable || []).map((v, i) => (
                                            <li key={`u${i}`}>Too vague to screen on: &ldquo;{v}&rdquo;</li>
                                        ))}
                                        {(coverage.conflictingRequirements || []).map((c, i) => (
                                            <li key={`c${i}`}>Conflicting ask: {typeof c === 'string' ? c : JSON.stringify(c)}</li>
                                        ))}
                                    </ul>
                                </section>
                            )}

                            {/* ── Adverse impact (four-fifths rule) ── */}
                            {adverseImpact && (
                                <section className={`${card} p-6 ${adverseImpact.applicable && !adverseImpact.passesFourFifths ? 'border-amber-200' : ''}`}>
                                    <div className="flex items-center gap-2 mb-1">
                                        <Scale size={15} className="text-slate-600" />
                                        <h2 className="text-sm font-black text-slate-900">Adverse impact</h2>
                                    </div>
                                    <p className="text-[11px] text-slate-500 mb-3 leading-relaxed">
                                        Selection rate by the cohort you recorded on each applicant. Cohorts are never
                                        guessed from a resume — {adverseImpact.cohortsAssigned} of {adverseImpact.scoredApplications} scored
                                        applicants have one.
                                    </p>
                                    {!adverseImpact.applicable ? (
                                        <p className="text-xs text-slate-600 leading-relaxed">{adverseImpact.reason}</p>
                                    ) : (
                                        <>
                                            <div className={`text-xs font-bold mb-2 ${adverseImpact.passesFourFifths ? 'text-emerald-700' : 'text-amber-800'}`}>
                                                Ratio {adverseImpact.ratio} — {adverseImpact.passesFourFifths ? 'clears' : 'below'} the 0.8 floor
                                            </div>
                                            <ul className="flex flex-col gap-1.5 text-xs text-slate-600 mb-3">
                                                {adverseImpact.groups.map((g) => (
                                                    <li key={g.group} className="flex items-center justify-between gap-3">
                                                        <span className="truncate">{g.group}{!g.reliable && <span className="text-slate-400"> · small group</span>}</span>
                                                        <span className="font-mono whitespace-nowrap">{g.selected}/{g.total} · {Math.round(g.rate * 100)}%</span>
                                                    </li>
                                                ))}
                                            </ul>
                                            <p className="text-xs text-slate-600 leading-relaxed">{adverseImpact.interpretation}</p>
                                            {adverseImpact.caveat && (
                                                <p className="text-[11px] text-amber-800 mt-2 leading-relaxed">{adverseImpact.caveat}</p>
                                            )}
                                        </>
                                    )}
                                    {adverseImpact.note && (
                                        <p className="text-[11px] text-slate-400 mt-2">{adverseImpact.note}</p>
                                    )}
                                </section>
                            )}

                            {/* ── Proxy warnings ── */}
                            {(rubric.proxyWarnings || []).length > 0 && (
                                <section className={`${card} p-6 border-rose-100`}>
                                    <div className="flex items-center gap-2 mb-3">
                                        <ShieldAlert size={15} className="text-rose-600" />
                                        <h2 className="text-sm font-black text-slate-900">Flagged checks</h2>
                                    </div>
                                    <ul className="flex flex-col gap-2.5 text-xs text-slate-600 leading-relaxed">
                                        {rubric.proxyWarnings.map((w, i) => (
                                            <li key={i} className="p-2.5 rounded-lg bg-rose-50 border border-rose-100 text-rose-800">
                                                {w.message || w.reason || (typeof w === 'string' ? w : JSON.stringify(w))}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                        </div>
                    </div>
                )}

                {/* ── Weight-change preview ── */}
                {preview && (
                    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-6">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[80vh] flex flex-col">
                            <div className="px-6 pt-5 pb-4 border-b border-slate-100">
                                <h3 className="text-base font-black text-slate-900">What this does to the rest</h3>
                                <p className="text-xs text-slate-500 mt-1">
                                    Weights always add up to 100, so changing one changes every other. Here is the whole picture
                                    before it applies.
                                </p>
                            </div>
                            <div className="flex-1 overflow-y-auto px-6 py-4">
                                <div className="flex flex-col gap-2">
                                    {(preview.after || []).map((r) => {
                                        const moved = r.weight !== r.weightBefore;
                                        return (
                                            <div key={r.ruleId} className={`flex items-center justify-between gap-4 px-3 py-2 rounded-lg ${moved ? 'bg-indigo-50/60' : ''}`}>
                                                <span className="text-xs text-slate-600 truncate flex-1">{r.ruleId}</span>
                                                <span className="text-xs font-bold whitespace-nowrap">
                                                    <span className="text-slate-400">{r.weightBefore}</span>
                                                    <span className="text-slate-300 mx-1.5">→</span>
                                                    <span className={moved ? 'text-indigo-700' : 'text-slate-500'}>{r.weight}</span>
                                                </span>
                                            </div>
                                        );
                                    })}
                                    {(preview.droppedOut || []).map((r) => (
                                        <div key={r.ruleId} className="flex items-center justify-between gap-4 px-3 py-2 rounded-lg bg-slate-50">
                                            <span className="text-xs text-slate-500 truncate flex-1">{r.ruleId}</span>
                                            <span className="text-xs font-bold text-slate-400 whitespace-nowrap">
                                                {r.weightBefore} → 0 · {r.reason}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                            <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-3">
                                <button
                                    onClick={() => setPreview(null)}
                                    className="px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-800"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={() => saveWeights(true)}
                                    disabled={busy === 'save'}
                                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-60"
                                >
                                    {busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : <CheckCircle2 size={15} />}
                                    Apply
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </main>
        </div>
    );
}
