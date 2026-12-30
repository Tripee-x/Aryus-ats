# Client pool recommendations

The live endpoint uses `topPoolMatches.js`, with evidence checks supplied by
`poolEvidenceMatcher.js`. The earlier weighted scoring module is not used by this UI.

Internal selection weights are role/title 45, required skills 35, experience 15,
and city 5. Dimensions not required by the job are omitted. Results start above
40; if fewer than 50 qualify, the cutoff falls in steps of 5 until at least 50
qualify or all relevant positive matches have been included. Results are not capped
at 50. Ties remain deterministic. No numerical fit values or cutoffs are returned.

Profiles with matching or related roles qualify for consideration. To broaden
further, an adjacent technical title must have actual required-skill evidence.
Missing titles with required-skill evidence remain reviewable. City and experience
alone cannot pull unrelated candidates into the list. Fewer than 50 profiles are
returned when there are fewer relevant profiles; the list is not padded.

The UI reuses the Tech Pool candidate table, profile dialog, and resume viewer in
`TalentCandidateViews.jsx`, with the shared authenticated download helper. It has
one Top matches list, a count, search, filters, pagination and a profile dialog.
Resume availability and version identifiers come from stored asset metadata; raw
asset credentials are not exposed in the recommendation response.
The dialog preserves match explanations and missing evidence. It has no category
tabs or percentages. These rules aid recruiter review, not automatic rejection.

Client pool jobs store `recommendationPool: "client_pool"` inside the existing
job pipeline configuration. They do not create a Company record, and
only this marker enables recommendations. Updates preserve the marker.
Company-portal accounts cannot create these jobs.

The source remains the existing Client pool parsed-resume database; separate
company membership is not present in its schema. Future mixed-company ingestion
requires explicit pool scoping before reuse.

Verification: run `node server/services/topPoolMatches.test.js`,
`node server/services/poolEvidenceMatcher.test.js`, and
`node server/controllers/jobRecommendationController.test.js` from the repo root.
