'use strict';
// Dry run by default: node scripts/flagNonResumeApplications.js [--apply]. Prints ids and counts only.
//
// Uploads that are not resumes are refused at intake, but older applications can still
// hold one, with a score and an AI summary written from it. --apply clears both and
// stores the same one-line reason the scoring queue writes, so the candidate page shows
// the "Not scored" card. It deletes scores, so check the dry run before applying it.
const { resumeSignals } = require('../services/ingestion/resumeSignals');
const { recruiterMessage } = require('../utils/recruiterMessage');

// One copy of the sentence: the one utils/recruiterMessage.js gives NOT_A_RESUME.
const NOT_A_RESUME_REASON = recruiterMessage({ code: 'NOT_A_RESUME' });

async function flagNonResumeApplications({ db, apply = false }) {
    const apps = await db.application.findMany({ select: { id: true, resumeText: true, atsScore: true } });
    const bad = apps.filter((a) => a.resumeText && !resumeSignals(a.resumeText).isResume);
    if (apply) {
        for (const a of bad) {
            await db.application.update({ where: { id: a.id }, data: { atsScore: null, aiSummary: null, atsFailureReason: NOT_A_RESUME_REASON } });
        }
    }
    return { scanned: apps.length, notResume: bad.length, ids: bad.map((a) => a.id), applied: apply };
}

if (require.main === module) {
    (async () => {
        // The screening services' client decrypts Application.resumeText.
        const { getServices } = require('../services/screeningBridge');
        const { db } = getServices();
        const report = await flagNonResumeApplications({ db, apply: process.argv.includes('--apply') });
        console.log(JSON.stringify(report));
        process.exit(0);
    })().catch((err) => {
        console.error('[flagNonResumeApplications] failed:', err && err.message);
        process.exit(1);
    });
}

module.exports = { flagNonResumeApplications, NOT_A_RESUME_REASON };
