// The tracker and mapping table live alongside the service tables in the shared database.
const normalizeEmail = value => String(value || '').trim().toLowerCase();
function normalizePhone(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
}

async function syncCandidateMapping(tx, candidate) {
    const email = normalizeEmail(candidate.email);
    const phone = normalizePhone(candidate.phoneNumber);
    if (!email && !phone) return 0;
    const matches = await tx.$queryRaw`
        SELECT id, "candidateName",
            LOWER(TRIM("normalizedEmail")) AS email,
            RIGHT(REGEXP_REPLACE("normalizedPhone", '[^0-9]', '', 'g'), 10) AS phone
        FROM resume_service.naukri_candidate_tracker
        WHERE (${email} <> '' AND LOWER(TRIM("normalizedEmail")) = ${email})
           OR (${phone} <> '' AND RIGHT(REGEXP_REPLACE("normalizedPhone", '[^0-9]', '', 'g'), 10) = ${phone})
        ORDER BY id
    `;
    // The existing table has one row per email/phone pair. Prefer both contacts,
    // then email, then phone when multiple tracker rows compete for that pair.
    const score = row => Number(Boolean(email && normalizeEmail(row.email) === email)) * 2
        + Number(Boolean(phone && normalizePhone(row.phone) === phone));
    matches.sort((a, b) => score(b) - score(a));
    const seen = new Set();
    for (const row of matches) {
        const mappedEmail = email || normalizeEmail(row.email) || 'no-email@unknown.com';
        const mappedPhone = phone || normalizePhone(row.phone) || '0000000000';
        const key = JSON.stringify([mappedEmail, mappedPhone]);
        if (seen.has(key)) continue;
        seen.add(key);
        const method = score(row) === 3 ? 'EXACT_BOTH' : score(row) === 2 ? 'EMAIL_MATCH' : 'PHONE_MATCH';
        await tx.$executeRaw`
            INSERT INTO resume_service.parsed_to_naukri_candidate_mapping
                (email, phone, "parsedCandidateId", "naukriCandidateId", "candidateName", "matchMethod", "matchedAt", "createdAt", "updatedAt")
            VALUES (${mappedEmail}, ${mappedPhone}, ${candidate.id}, ${row.id},
                ${candidate.candidateName || row.candidateName}, ${method}, NOW(), NOW(), NOW())
            ON CONFLICT (email, phone) DO UPDATE SET
                "parsedCandidateId" = EXCLUDED."parsedCandidateId",
                "naukriCandidateId" = EXCLUDED."naukriCandidateId",
                "candidateName" = EXCLUDED."candidateName",
                "matchMethod" = EXCLUDED."matchMethod",
                "updatedAt" = NOW()
        `;
    }
    return seen.size;
}

module.exports = { syncCandidateMapping, normalizeEmail, normalizePhone };
