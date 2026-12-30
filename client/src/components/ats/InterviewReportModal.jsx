import React from 'react';
import { formatISTDateTime } from '../../utils/dateUtils';
import { isNotAssessed, numberOrNull, overallReportScore, roundScoreText, videoRoundSummary } from './reportScores';

function parseStoredJSON(value, fallback) {
    if (value == null || value === '') return fallback;
    let parsed = value;
    for (let i = 0; i < 3; i += 1) {
        if (typeof parsed !== 'string') return parsed;
        try {
            parsed = JSON.parse(parsed);
        } catch {
            return fallback;
        }
    }
    return parsed;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function getScoreMeta(scoreValue) {
    const score = numberOrNull(scoreValue);
    if (score === null) return null;
    if (score >= 80) return { label: 'Top Tier', bg: '#ecfdf5', border: '#6ee7b7', color: '#047857' };
    if (score >= 65) return { label: 'Strong', bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' };
    if (score >= 50) return { label: 'Mid', bg: '#fefce8', border: '#fde68a', color: '#b45309' };
    return { label: 'Low', bg: '#fef2f2', border: '#fca5a5', color: '#dc2626' };
}

function ScorePill({ label, value, meta }) {
    if (value == null) return null;
    return (
        <div style={{ padding: '12px 14px', borderRadius: 12, background: '#fff', border: '1px solid #dbeafe' }}>
            <div style={{ fontSize: '0.74rem', color: '#64748b', marginBottom: 6, textTransform: 'uppercase', fontWeight: 700 }}>{label}</div>
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#0f172a' }}>{value}</div>
            {meta && (
                <div style={{ marginTop: 8 }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '4px 10px', borderRadius: 999, background: meta.bg, border: `1.5px solid ${meta.border}`, color: meta.color }}>
                        {meta.label}
                    </span>
                </div>
            )}
        </div>
    );
}

// Each point is a sentence of its own, so they are listed, not joined with commas.
function PointList({ items }) {
    return (
        <ul style={{ margin: 0, paddingLeft: 18, listStyle: 'disc' }}>
            {items.map((item, idx) => <li key={idx}>{String(item)}</li>)}
        </ul>
    );
}

function resolveOptionLabel(options, value) {
    if (value == null || value === '') return 'Not answered';
    if (typeof value === 'number' && options[value] != null) return options[value];
    const numeric = Number(value);
    if (Number.isInteger(numeric) && options[numeric] != null) return options[numeric];
    return String(value);
}

export default function InterviewReportModal({
    assignment,
    onClose,
    title = 'Interview Assessment & Reports',
    subtitle = null,
    primaryActionLabel = null,
    onPrimaryAction = null,
    embedded = false
}) {
    if (!assignment || !assignment.interview) return null;

    const transcript = asArray(parseStoredJSON(assignment.interview.chatTranscript, []));
    const videoRounds = asArray(parseStoredJSON(assignment.interview.videoRounds, []));
    const mcqResults = asArray(parseStoredJSON(assignment.interview.mcqResults, []));
    const mcqQuestions = asArray(parseStoredJSON(assignment.interview.mcqQuestions, parseStoredJSON(assignment.mcqQuestions, [])));
    const proctoringSnapshots = asArray(parseStoredJSON(assignment.interview.proctoringSnapshots, []))
        .filter(snapshot => typeof snapshot?.imageData === 'string' && snapshot.imageData.startsWith('data:image/'));
    const report = parseStoredJSON(assignment.interview.aiReport, null);
    // A failed report generation has no score; never fall back to 0 or 75.
    const overallScore = overallReportScore(report);
    const chatScore = numberOrNull(report?.chat_score);
    const mcqScore = numberOrNull(report?.mcq_score)
        ?? (mcqResults.length
            ? Math.round((mcqResults.filter(result => result?.isCorrect).length / mcqResults.length) * 100)
            : null);
    const { average: avgVideoScore, score: videoScore, text: videoScoreText } = videoRoundSummary(videoRounds, report);
    const overallMeta = getScoreMeta(overallScore);
    const mcqMeta = getScoreMeta(mcqScore);
    const chatMeta = getScoreMeta(chatScore);
    const mcqCorrect = mcqResults.filter(result => result?.isCorrect).length;

    return (
        <>
            {!embedded && <div className="candidate-drawer-overlay" onClick={onClose} />}
            <div
                className={embedded
                    ? 'bg-white border border-slate-100 rounded-2xl shadow-[0_1px_4px_rgba(15,23,42,0.06)] overflow-hidden'
                    : 'candidate-drawer'}
                style={embedded ? undefined : { width: 860, maxWidth: 'calc(100vw - 32px)', zIndex: 99999 }}
            >
                <div className={embedded ? 'px-6 py-5 border-b border-slate-100 flex items-start justify-between gap-3' : 'candidate-drawer-header'}>
                    <div>
                        <h2 style={{ margin: 0, marginBottom: subtitle ? 6 : 0, fontSize: embedded ? '1.1rem' : undefined }}>{title}</h2>
                        {subtitle && <div style={{ fontSize: '0.86rem', color: '#64748b', lineHeight: 1.5 }}>{subtitle}</div>}
                    </div>
                    {!embedded && <button className="candidate-drawer-close" aria-label="Close" onClick={onClose}>x</button>}
                </div>
                <div className={embedded ? 'p-6' : 'candidate-drawer-body'} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                    {report ? (
                        <div style={{ background: '#eff6ff', padding: 20, borderRadius: 12, border: '1px solid #bfdbfe' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
                                <div>
                                    <h3 style={{ margin: '0 0 6px', fontSize: '1rem', color: '#1e293b' }}>AI Assessment</h3>
                                    <div style={{ fontSize: '0.86rem', color: '#475569' }}>
                                        Review the AI summary and transcript before opening the final review form.
                                    </div>
                                </div>
                                {overallMeta && (
                                    <span style={{ fontSize: '0.76rem', fontWeight: 700, padding: '6px 12px', borderRadius: 999, background: overallMeta.bg, border: `1.5px solid ${overallMeta.border}`, color: overallMeta.color }}>
                                        AI Rank: {overallMeta.label}
                                    </span>
                                )}
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                                <ScorePill label="Overall Score" value={overallScore != null ? `${overallScore}/100` : null} meta={overallMeta} />
                                <ScorePill label="MCQ Score" value={roundScoreText(mcqScore, mcqResults.length > 0)} meta={mcqMeta} />
                                <ScorePill label="Chat Score" value={roundScoreText(chatScore, transcript.length > 0)} meta={chatMeta} />
                                <ScorePill label="Video Score" value={videoScoreText} meta={getScoreMeta(videoScore)} />
                                <div style={{ padding: '12px 14px', borderRadius: 12, background: '#fff', border: '1px solid #dbeafe' }}>
                                    <div style={{ fontSize: '0.74rem', color: '#64748b', marginBottom: 6, textTransform: 'uppercase', fontWeight: 700 }}>Decision</div>
                                    <div style={{ fontSize: '1.05rem', fontWeight: 700, color: report.recommendation === 'Hire' ? '#10b981' : report.recommendation === 'Reject' ? '#dc2626' : '#b45309' }}>
                                        {report.recommendation || 'Pending'}
                                    </div>
                                </div>
                            </div>

                            <div style={{ marginTop: 16 }}>
                                <div style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: 6, textTransform: 'uppercase', fontWeight: 700 }}>Summary</div>
                                <p style={{ margin: 0, fontSize: '0.92rem', color: '#334155', lineHeight: 1.6 }}>{report.summary || 'No summary available.'}</p>
                            </div>

                            {(Array.isArray(report.strengths) || Array.isArray(report.areas_for_improvement)) && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, marginTop: 16 }}>
                                    <div style={{ padding: 14, borderRadius: 12, background: '#fff', border: '1px solid #dbeafe' }}>
                                        <div style={{ fontSize: '0.78rem', color: '#047857', marginBottom: 8, textTransform: 'uppercase', fontWeight: 700 }}>Strengths</div>
                                        <div style={{ fontSize: '0.88rem', color: '#334155', lineHeight: 1.6 }}>
                                            {Array.isArray(report.strengths) && report.strengths.length > 0 ? <PointList items={report.strengths} /> : 'No strengths captured.'}
                                        </div>
                                    </div>
                                    <div style={{ padding: 14, borderRadius: 12, background: '#fff', border: '1px solid #dbeafe' }}>
                                        <div style={{ fontSize: '0.78rem', color: '#b45309', marginBottom: 8, textTransform: 'uppercase', fontWeight: 700 }}>Areas to Improve</div>
                                        <div style={{ fontSize: '0.88rem', color: '#334155', lineHeight: 1.6 }}>
                                            {Array.isArray(report.areas_for_improvement) && report.areas_for_improvement.length > 0 ? <PointList items={report.areas_for_improvement} /> : 'No improvement notes captured.'}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div style={{ color: '#64748b', fontSize: '0.9rem', padding: '16px 0' }}>No AI report available yet.</div>
                    )}

                    {mcqResults.length > 0 && (
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 16px', paddingBottom: 8, borderBottom: '1px solid #e2e8f0' }}>
                                <h3 style={{ margin: 0, fontSize: '1rem', color: '#1e293b' }}>MCQ Round Results</h3>
                                <div style={{ padding: '4px 10px', background: '#dbeafe', color: '#1d4ed8', borderRadius: 20, fontSize: '0.8rem', fontWeight: 700 }}>
                                    {mcqCorrect}/{mcqResults.length} correct{mcqScore != null ? ` · ${mcqScore}/100` : ''}
                                </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {mcqResults.map((result, idx) => {
                                    const question = mcqQuestions[idx] || {};
                                    const options = asArray(question.options || question.choices);
                                    const selectedLabel = resolveOptionLabel(options, result.selectedOption);
                                    const correctLabel = resolveOptionLabel(options, result.correctOption);

                                    return (
                                        <div
                                            key={idx}
                                            style={{
                                                padding: 14,
                                                borderRadius: 12,
                                                border: `1px solid ${result.isCorrect ? '#bbf7d0' : '#fecaca'}`,
                                                background: result.isCorrect ? '#f0fdf4' : '#fef2f2'
                                            }}
                                        >
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginBottom: 8 }}>
                                                <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#1e293b', lineHeight: 1.45 }}>
                                                    Q{idx + 1}: {result.question || question.question || 'Question unavailable'}
                                                </div>
                                                <span style={{
                                                    flexShrink: 0,
                                                    fontSize: '0.72rem',
                                                    fontWeight: 800,
                                                    padding: '4px 8px',
                                                    borderRadius: 999,
                                                    color: result.isCorrect ? '#047857' : '#b91c1c',
                                                    background: result.isCorrect ? '#dcfce7' : '#fee2e2'
                                                }}>
                                                    {result.isCorrect ? 'Correct' : 'Incorrect'}
                                                </span>
                                            </div>

                                            {options.length > 0 && (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                                                    {options.map((option, optionIdx) => {
                                                        const isSelected = result.selectedOption === optionIdx || result.selectedOption === option;
                                                        const isCorrectOption = result.correctOption === optionIdx || result.correctOption === option;
                                                        return (
                                                            <div
                                                                key={optionIdx}
                                                                style={{
                                                                    padding: '7px 9px',
                                                                    borderRadius: 8,
                                                                    border: `1px solid ${isCorrectOption ? '#86efac' : isSelected ? '#fca5a5' : '#e2e8f0'}`,
                                                                    background: isCorrectOption ? '#dcfce7' : isSelected ? '#fee2e2' : '#fff',
                                                                    color: isCorrectOption ? '#166534' : isSelected ? '#991b1b' : '#475569',
                                                                    fontSize: '0.82rem',
                                                                    fontWeight: isCorrectOption || isSelected ? 700 : 500
                                                                }}
                                                            >
                                                                {option}
                                                                {isCorrectOption ? ' · Correct answer' : isSelected ? ' · Candidate selected' : ''}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            <div style={{ fontSize: '0.8rem', color: '#475569', lineHeight: 1.5 }}>
                                                Selected: <strong>{selectedLabel}</strong> · Correct: <strong>{correctLabel}</strong>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {transcript.length > 0 && (
                        <div>
                            <h3 style={{ margin: '0 0 16px', fontSize: '1rem', color: '#1e293b', paddingBottom: 8, borderBottom: '1px solid #e2e8f0' }}>Chat Transcript</h3>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: 360, overflowY: 'auto', paddingRight: 8 }}>
                                {transcript.map((msg, idx) => (
                                    <div key={idx} style={{ padding: 14, borderRadius: 12, background: msg.sender === 'ai' ? '#f1f5f9' : '#e0e7ff', alignSelf: msg.sender === 'ai' ? 'flex-start' : 'flex-end', maxWidth: '85%' }}>
                                        <div style={{ fontSize: '0.75rem', fontWeight: 700, color: msg.sender === 'ai' ? '#475569' : '#4338ca', marginBottom: 4, textTransform: 'uppercase' }}>
                                            {msg.sender === 'ai' ? 'Interview Assistant' : 'Candidate'}
                                        </div>
                                        <div style={{ fontSize: '0.9rem', color: '#1e293b', lineHeight: 1.5 }}>{msg.text}</div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {videoRounds.length > 0 && (
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 16px', paddingBottom: 8, borderBottom: '1px solid #e2e8f0' }}>
                                <h3 style={{ margin: 0, fontSize: '1rem', color: '#1e293b' }}>Video Round Reports</h3>
                                {avgVideoScore !== null && (
                                    <div style={{ padding: '4px 10px', background: '#e0e7ff', color: '#4338ca', borderRadius: 20, fontSize: '0.8rem', fontWeight: 700 }}>
                                        Overall Avg Score: {avgVideoScore}/100
                                    </div>
                                )}
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                                {videoRounds.map((vr, idx) => (
                                    <div key={idx} style={{ padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', background: '#fff' }}>
                                        <div style={{ fontSize: '0.9rem', fontWeight: 600, color: '#1e293b', marginBottom: 8, lineHeight: 1.45 }}>
                                            Q{vr.questionNumber || vr.round || (idx + 1)}: {vr.question || report?.video_round_ratings?.[idx]?.question || vr.topic || 'Question unavailable'}
                                        </div>
                                        {vr.videoPath && (
                                            <video src={vr.videoPath} controls style={{ width: '100%', borderRadius: 8, marginBottom: 12, maxHeight: 300, background: '#000' }} />
                                        )}
                                        <div style={{ fontSize: '0.85rem', color: '#475569', marginBottom: 12 }}>
                                            <strong>Transcript:</strong> {vr.transcript || (isNotAssessed(vr) ? 'Not assessed: this answer could not be transcribed.' : 'No transcript available.')}
                                        </div>
                                        {vr.aiAnalysis && (
                                            <div style={{ padding: 12, background: '#f8fafc', borderRadius: 8 }}>
                                                <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#0f172a', marginBottom: 4 }}>
                                                    AI Feedback (Score: {isNotAssessed(vr) ? 'Not assessed' : numberOrNull(vr.aiAnalysis.score) === null ? 'not available' : `${vr.aiAnalysis.score}/100`})
                                                </div>
                                                <div style={{ fontSize: '0.85rem', color: '#334155' }}>{vr.aiAnalysis.feedback || 'No feedback.'}</div>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {proctoringSnapshots.length > 0 && (
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 16px', paddingBottom: 8, borderBottom: '1px solid #e2e8f0' }}>
                                <h3 style={{ margin: 0, fontSize: '1rem', color: '#1e293b' }}>Proctoring Snapshots</h3>
                                <div style={{ padding: '4px 10px', background: '#fef3c7', color: '#92400e', borderRadius: 20, fontSize: '0.8rem', fontWeight: 700 }}>
                                    {proctoringSnapshots.length} capture{proctoringSnapshots.length !== 1 ? 's' : ''}
                                </div>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(132px, 1fr))', gap: 12 }}>
                                {proctoringSnapshots.map((snapshot, idx) => {
                                    const round = String(snapshot.round || 'round').replace(/_/g, ' ').toUpperCase();
                                    const reason = String(snapshot.reason || 'capture').replace(/_/g, ' ');
                                    const capturedAt = snapshot.capturedAt
                                        ? formatISTDateTime(snapshot.capturedAt)
                                        : 'Time unavailable';

                                    return (
                                        <a
                                            key={snapshot.id || idx}
                                            href={snapshot.imageData}
                                            target="_blank"
                                            rel="noreferrer"
                                            style={{
                                                display: 'block',
                                                textDecoration: 'none',
                                                border: '1px solid #e2e8f0',
                                                borderRadius: 12,
                                                overflow: 'hidden',
                                                background: '#fff'
                                            }}
                                        >
                                            <img
                                                src={snapshot.imageData}
                                                alt={`Proctoring snapshot ${idx + 1}`}
                                                style={{ display: 'block', width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', background: '#0f172a' }}
                                            />
                                            <div style={{ padding: '8px 9px' }}>
                                                <div style={{ fontSize: '0.7rem', fontWeight: 800, color: '#334155', lineHeight: 1.3 }}>
                                                    {round}
                                                </div>
                                                <div style={{ fontSize: '0.68rem', color: '#64748b', lineHeight: 1.35, marginTop: 3, textTransform: 'capitalize' }}>
                                                    {reason}
                                                </div>
                                                <div style={{ fontSize: '0.64rem', color: '#94a3b8', lineHeight: 1.35, marginTop: 3 }}>
                                                    {capturedAt}
                                                </div>
                                            </div>
                                        </a>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {(primaryActionLabel && onPrimaryAction) && (
                        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4, borderTop: '1px solid #e2e8f0' }}>
                            <button className="ats-btn ats-btn-primary" onClick={onPrimaryAction}>
                                {primaryActionLabel}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}
