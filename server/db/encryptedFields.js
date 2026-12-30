// Explicit allow-list of fields encrypted at rest. Check this file every time a new
// column could carry candidate text, a quote, a transcript, or a money figure: it is
// easy to add such a column and forget to list it here.
//
// Model and field names must match schema.prisma exactly. An entry naming a column that
// does not exist does nothing: the walker in db/client.js never finds the field and
// writes the value in the clear, while the list reads as if it were covered.
// encryptedFields.test.js checks every entry against schema.prisma for that reason.
const ENCRYPTED_FIELDS = {
  Application: [
    'resumeText',
    'parsedResumeJson',
    'questionnaireAnswers',
    // Recruiter-typed candidate detail from a manual upload: phone, current and
    // expected CTC, notice period, locations. Money figures and contact details
    // about a named person — exactly what this list exists for.
    'recruiterEnteredJson',
    // The same classes of data, typed by the candidate on the apply form instead of
    // by a recruiter: contact details, salary figures, employment history.
    'candidateEnteredJson',
    // Hidden-text findings recorded at upload. integrityScanner keeps up to 200
    // characters of each hidden run as `quarantined_text`: the candidate's own
    // words, the same case as CandidateScore.integrityJson below. Written by
    // utils/prismaClient.js (its ENCRYPTED_JSON_FIELDS, in
    // utils/prismaEncryption.js); listed here so screeningRunner's read through
    // this client decrypts it. Some rows hold a plain object, which decryptField
    // passes straight through.
    'ingestionIntegrityJson',
  ],
  // The column is `content`. `body` is what db/repositories/applicationRepository.js
  // calls it above the repository line.
  Note: ['content'],
  // Encrypted by utils/prismaClient.js on write. Listed here so a read through
  // this client decrypts them instead of handing back `enc:` ciphertext:
  // applicationRepository's CANDIDATE_SUMMARY selects `phone` on every
  // findById/listForJob, and screeningRunner reads those.
  Candidate: ['resumeText', 'phone'],
  // A reviewer's written assessment of a named candidate.
  ReviewAssignment: ['feedback'],
  // reasoning and summaryJson quote and paraphrase the resume; reviewNote is a
  // human's written assessment of a named person.
  //
  // integrityJson reads like metadata but holds verbatim candidate text:
  // integrityScanner records up to 200 characters of the candidate's own document
  // as the evidence behind a finding (the mirrored JD passage, the homoglyph
  // sentence). decryptField passes plaintext straight through, so rows stored
  // unencrypted still read correctly.
  //
  // scoreMetricsJson is deliberately not here. Its schema comment promises "Rule
  // IDs and verdicts only — no candidate text", which is what keeps it queryable.
  // screeningRunner.stripQuotesFromMetrics keeps that promise by removing evidence
  // quotes before the column is written.
  CandidateScore: ['reasoning', 'summaryJson', 'reviewNote', 'integrityJson'],
  // evidenceQuote is verbatim candidate text, the single most sensitive column
  // in the screening domain.
  EvidenceItem: ['evidenceQuote'],
  ScreeningDecisionLog: ['detailJson'],
  // Mirrors utils/prismaClient.js's entry for the same table. The bulk-upload
  // path writes through that client; this entry is here so a read through the
  // screening client decrypts rather than handing back `enc:` ciphertext.
  // ingestionIntegrityJson: the parse-time copy of Application's (see above).
  BulkUploadItem: ['resumeText', 'candidateName', 'candidateEmail', 'phone', 'ingestionIntegrityJson'],
  // Interview's transcript and report columns (chatTranscript / aiReport /
  // videoTranscript) are listed in utils/prismaClient.js.
  InterviewAssignment: ['accessKey'],
  // remarks is on ClientSubmission, not ClientFeedback, and utils/prismaClient.js lists it.
  ClientSubmission: ['remarks'],
};

module.exports = { ENCRYPTED_FIELDS };
