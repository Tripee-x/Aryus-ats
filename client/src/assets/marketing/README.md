# Ats marketing images

Real screenshots of the app running on the fictional demo data. Nothing is edited after capture: if a number looks wrong, fix the demo data and capture again.

| File | Screen | Used on |
| --- | --- | --- |
| `hero-platform-overview.webp` | Staff dashboard | Home and Product heroes |
| `hiring-pipeline.webp` | Jobs list | Home, pipeline section |
| `staffing-workspace.webp` | Client submission tracker | Home and Staffing |
| `candidate-experience.webp` | Candidate dashboard | Home, candidate section |
| `applicants-ranking.webp` | Applicants of the scored job, best score first | ATS page |
| `screening-evidence.webp` | One candidate's score with its evidence | ATS page |

The other product previews are drawn in `src/marketing/MarketingComponents.jsx` and labelled "Sample data".

## Capturing again

Start the server with `DEMO_MODE=true` and the client, then run:

```bash
PLAYWRIGHT_CORE_PATH=/path/to/playwright-core node scripts/capture-marketing-screenshots.mjs
```

Set `APP_ORIGIN` if the client is not on `http://localhost:5173`.

## Logo

`src/assets/ats-logo.svg` is the wordmark and `public/favicon.svg` is the mark. `public/ats-logo.png` is the wordmark for emails, so keep its filename.
