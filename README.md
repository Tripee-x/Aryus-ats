# Ats

An applicant tracking system that screens resumes against a rubric a person has approved, and shows the evidence behind every score.

**Live demo, no sign-in: https://ats-aryu.vercel.app/demo**

![One candidate's screening result: a score of 82, with the resume quote behind each criterion](client/src/assets/marketing/screening-evidence.webp)

## Try the demo

Open **[ats-aryu.vercel.app/demo](https://ats-aryu.vercel.app/demo)** and choose recruitment manager, recruiter or candidate. There is no sign-up and no password.

![The demo asks for a role: recruitment manager, recruiter or candidate](docs/demo-entry.webp)

A good first stop is **Applicants** as the recruitment manager: choose **Senior Backend Engineer, Node.js** (49 applicants) or **Senior Backend Engineer, Payments Reconciliation** (15), open a candidate, then **ATS & Screening**. The list leaves out rejected candidates until you tick **Show rejected candidates**.

Every candidate and client in the demo is fictional. Everyone shares the same data, and it resets every night at about 02:00 IST (20:30 UTC). Please do not upload a real resume: other visitors can open it, and live scoring and interviews send its text, without contact details, to an outside AI provider.

## What it does

- **Jobs and applications:** a public careers page, an apply flow, single and bulk resume upload, and a configurable pipeline per job.
- **Screening:** a job description becomes a rubric. A person reviews and freezes it, and every candidate for that job is judged against the same version.
- **Evidence:** a verdict needs a quote that is found in the candidate's own resume. The model gives verdicts and quotes; the score arithmetic and the hard requirements are computed in code.
- **People decide:** screening never rejects a candidate or moves them in the pipeline. See the [scoring rules](docs/ATS_SCORING_STRATEGY.md).
- **Privacy:** names, emails, phone numbers and links are masked before a screening model call. Interviews and phone screening keep only the first name. Resume text is encrypted in the database. Scanned resumes are read on the server with Tesseract. See [data protection](docs/DATA_PROTECTION.md).
- **Interviews and client work:** AI and live video interviews, a company portal, a client pool, work orders and follow-ups. The demo hides the client pool.

![Staff dashboard with fictional demo data](client/src/assets/marketing/hero-platform-overview.webp)

## Limits

- This is a personal project. It has had no independent security, bias or legal review.
- **Two kinds of score in the demo.** The 63 scores that are already there are saved results of one earlier run per job: `deepseek-flash` answered for the Node.js job and `claude-opus-5-6` for the payments job, and the app's own code checked the quotes and computed the scores. A resume you add is scored live by DeepSeek (`deepseek-flash`) through the same code.
- **Hidden text in a resume is flagged, not removed.** Sentences recognised as instructions to the screener are cut out before scoring. Other hidden text, such as white keywords, still reaches the model, and the recruiter sees a warning.
- **Live AI has a small daily limit** that all visitors share, and each visitor has a limit too. When it is used up, saved results still work and a new resume is stored without a score. The shared limit renews at 00:00 UTC (05:30 IST).
- The demo sends no email and makes no phone calls. AI interviews with questions and chat work, and so does filling in a job from its description; both use the same DeepSeek model and daily limit. Video answers do not: they need Groq to transcribe speech, and the demo has no key for it.
- The demo runs on free hosting. The first request after a quiet period is slower, and one upload request can carry about 4 MB. The web client therefore accepts files up to 4 MB and sends a bulk upload in several requests, up to 1,000 resumes per selection.
- Each visitor also has a limit on demo sessions, uploads and registrations ([all limits](DEPLOYMENT.md#demo-limits)). These are counted in the memory of each running server instance, so a restart clears them and a second instance counts separately.
- The server is built to run as one instance. Several would need shared Socket.IO state and shared rate limits, which are not built.
- Google sign-in, email, phone screening and file storage in Cloudinary need your own keys.

## How it is built

```
Browser ── React 19 + Vite (client/)
   │  /api and Socket.IO
Server ─── Express 5, Prisma, screening engine (server/)
   ├── PostgreSQL        data, and a durable queue for scoring jobs
   ├── file storage      local disk, Supabase Storage or Cloudinary
   └── AI providers      DeepSeek by default for screening
```

| Path | Contents |
|---|---|
| `client/` | web client: public pages, candidate, staff and company portals |
| `server/` | API, realtime server and screening engine |
| `server/demo/` | fictional demo data |
| `server/evals/` | offline checks of the scoring engine |
| `resume-service/` | separate command-line resume parser, not part of the web app |
| `vercel.json` | one Vercel project: client at `/`, API container at `/api` |

## Run it locally

You need Node 22 or newer and PostgreSQL. Reading scanned resumes also needs Tesseract and Poppler (`brew install tesseract poppler`).

**1. Server**

```bash
git clone https://github.com/Tripee-x/Aryus-ats.git
cd Aryus-ats
createdb ats
cd server
cp .env.example .env
openssl rand -hex 32        # run it twice: one value for JWT_SECRET, one for ENCRYPTION_KEY
```

Set these in `server/.env`. Port 4000 is where the client's development proxy looks, and macOS uses 5000 for AirPlay.

```bash
DATABASE_URL=postgresql://YOUR_USERNAME@localhost:5432/ats   # Prisma needs the user name; add :PASSWORD if yours has one
JWT_SECRET=<first value>
ENCRYPTION_KEY=<second value>
PORT=4000
DEMO_MODE=true              # demo data and one-click entry; leave it out for an empty system
```

```bash
npm install
npm run prisma:generate
npm run db:deploy           # creates the tables
npm run demo:init           # loads the demo data; needs an empty database and empty file storage
npm run dev
```

**2. Client**, in a second terminal, from the repository folder:

```bash
cd client
npm install
VITE_API_URL=/ npm run dev  # then open http://localhost:5173/demo
```

Live AI is off by default in demo mode. To turn it on, set `DEEPSEEK_API_KEY` and a daily limit in `DEMO_AI_DAILY_BUDGET_USD`.

Without `DEMO_MODE`, skip `demo:init` and create the first administrator with `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` and `npm run seed:admin`. Then sign in at `/staff-login`. Screening new resumes needs a `DEEPSEEK_API_KEY`. Every setting is described in [server/.env.example](server/.env.example).

## Tests

```bash
cd server && DEMO_MODE= BREVO_API_KEY= SMTP_HOST= npm test && npm run lint
cd client && npm test && npm run build
cd resume-service && npm ci && npm test
```

Run each line from the repository folder. The tests make no AI calls, and the server tests block outside network access and do not connect to a database. They do read `server/.env`: the empty values above switch off demo mode and the example mail settings. Without a `server/.env`, set `JWT_SECRET`, `ENCRYPTION_KEY` and `DATABASE_URL` to any valid values.

## More

- [Deployment](DEPLOYMENT.md)
- [Phone screening with Twilio](docs/TWILIO_VOICE_SCREENING.md)
- [Resume parser](resume-service/README.md)
