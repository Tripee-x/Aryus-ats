# Deployment

The live demo is one Vercel project that serves everything on one domain. `vercel.json` defines two services:

| Service | Source | Runs as | Path |
|---|---|---|---|
| `web` | `client/` | static Vite build | `/` |
| `api` | `server/Dockerfile` | container on Vercel Functions, Mumbai (`bom1`) | `/api` |

The API is a container because it runs Tesseract and Poppler to read scanned resumes. The database and the private `resumes` file bucket are in a Supabase project in the same region.

## Deploy

```bash
npx vercel deploy --prod --archive=tgz
```

`--archive=tgz` sends one compressed file. Without it, files upload one at a time, which is much slower.

Run database migrations first when `server/prisma/migrations` has changed:

```bash
cd server && DATABASE_URL="<Supabase session pooler URL, port 5432>" npm run db:deploy
```

Prisma creates tables that Supabase's automatic REST API would open to the public `anon` key. After a migration that adds a table, enable row level security on it. The app connects as the table owner, so it is not affected.

## Settings (Vercel, Production)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Supabase **transaction** pooler URL (port 6543), with `sslmode=require&pgbouncer=true` and without `connection_limit`. Do not use the session pooler (port 5432) here: it allows 15 connections in all, and several containers together use them up. Only migrations need it |
| `PRISMA_CONNECTION_LIMIT=5` | connections per database client in one container. A `connection_limit` inside `DATABASE_URL` overrides it |
| `PRISMA_POOL_TIMEOUT=20` | seconds a query waits for a free connection |
| `JWT_SECRET` | signs sessions |
| `ENCRYPTION_KEY` | 64 hex characters. Changing it makes existing encrypted rows unreadable |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` | file storage |
| `CLIENT_URL` | public address, used for CORS and links |
| `PORT` | port the container listens on |
| `RATE_LIMIT_MAX=1000` | API requests per visitor address per 15 minutes |
| `VITE_API_URL=/` | build-time: the browser calls the API on the same domain |
| `SOCKET_IO_PATH` and `VITE_SOCKET_PATH`, both `/api/socket.io` | only `/api` reaches the container, so Socket.IO has to live under it. The two must match |
| `LONG_POLL_JOB_STATUS=true` | holds job status requests open so the container stays awake while a scoring job runs |
| `DEMO_MODE=true` | one-click entry at `/demo`, daily reset, no outgoing email or phone calls |
| `CRON_SECRET` | authorises the daily reset. Vercel sends it with the cron request |
| `DEMO_AI_DAILY_BUDGET_USD=0.25` | most the demo may spend on live AI per UTC day. `0` or unset, the default, switches live AI off |
| `DEEPSEEK_API_KEY` | live scoring with `deepseek-flash` |
| `SCORING_WORKER_CONCURRENCY=4` | resumes scored at once. See [Live AI](#live-ai) for why the default of 20 is too many here |

Do not set `STORAGE_DRIVER` on Vercel. Its container builder reads the same name and the build fails. The API uses Supabase on its own when the three `SUPABASE_*` values are present.

`VITE_*` values are compiled into the client, so changing one needs a new deploy.

## Headers and caching

`vercel.json` sets the security headers. Files in `/assets/` have a hash in their name and are cached for a year; pages are always revalidated.

The Content-Security-Policy allows the outside services the client uses: Google Fonts, Google sign-in, and the face detection model on jsDelivr. Images and embedded documents may come from any HTTPS address. A new outside script or API has to be added there, or the browser blocks it.

## Demo data

```bash
cd server && DEMO_MODE=true npm run demo:init
```

This fills an empty database and marks both the database and the file storage as demo ones. It refuses to start if either already holds data. The storage marker is a small text file, so a bucket that restricts file types must allow `text/plain`. It needs `DATABASE_URL`, `ENCRYPTION_KEY`, `JWT_SECRET` and the `SUPABASE_*` values of that deployment. A Vercel cron job then calls `/api/demo/reset` every day at about 02:00 IST. The reset refuses to run without the markers, so it cannot erase real rows or files. It loads 2,264 rows: 5 jobs, 68 candidates and 70 applications, 63 of them scored.

To load changed demo data after a deploy, call the reset once instead of `demo:init`:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://YOUR_DOMAIN/api/demo/reset
```

### Demo limits

| Limit | Value |
|---|---|
| Per visitor address: demo sessions | 30 per 15 minutes |
| Per visitor address: failed password logins | 10 per 15 minutes |
| Per visitor address: registrations | 30 per 15 minutes |
| Per visitor address: bulk imports | 10 per hour |
| Per visitor address: uploads | 120 files and 200 MB per hour |
| Per visitor address: AI requests and queued scorings | 60 per 24 hours (`DEMO_AI_CALLS_PER_VISITOR`) |
| Everyone together, until the next reset | 5,000 candidates and 500 MB of files (`DEMO_STORAGE_MAX_MB`) |

A request over a limit is answered with 429. The limits per visitor address are counted in the memory of each running container: a restart clears them, and a second container counts separately. The daily AI budget is counted in the database, so it is shared and survives a restart.

### Live AI

The public demo scores new resumes, reads job descriptions and holds chat interviews live, all with DeepSeek (`deepseek-flash`, set by the demo data). It needs `DEEPSEEK_API_KEY` and a `DEMO_AI_DAILY_BUDGET_USD` above `0`. Anyone can enter the demo and use that budget, so set it to the most you accept paying per day.

- **How it is counted.** Before each call the most that call could cost is reserved, and the reservation is replaced by the real cost a few seconds after the call ends. Many calls at once can therefore reach the limit while little has been spent. One scoring call reserves about $0.012, or $0.024 in DeepSeek's peak hours, so keep `SCORING_WORKER_CONCURRENCY` low with a small budget.
- **When it is used up.** Saved results still work. A new resume is stored without a score and says why. It is not scored later on its own: someone has to start scoring again.
- **When it renews.** At 00:00 UTC (05:30 IST). The nightly reset runs earlier, at 20:30 UTC, and keeps the usage records of the current UTC day, so it does not hand out a second budget. It does delete the resumes visitors added, scored or not.
- **What it costs.** Measured once each with `deepseek-flash`: reading a job description $0.0006, an assigned interview with 4 chat questions and its report $0.003, a mock interview with 5 multiple-choice and 4 chat questions and its report $0.011.
- **What counts for a visitor.** Every AI request and every queued scoring takes one of the visitor's 60. A request that fails before it reaches a model gives it back.
- **What is not covered.** Video answers, because speech is transcribed and spoken by Groq only. Without `GROQ_API_KEY` they are refused, and so is a mock interview that includes a video round. Jobs and interviews set up in the demo leave the video round out, so nobody gets stuck at it.

Outside the demo, interviews and mock interviews use Groq until an administrator picks another model under AI usage.

## Upload limits

| Where | Limit |
|---|---|
| Web client | 4 MB per file, 1,000 files per bulk selection, sent in several requests |
| Server, resumes | 10 MB per file; 100 files and 150 MB per bulk request |
| Server, job description file | 5 MB |
| Vercel | 4.5 MB per request, which is why the web client stops at 4 MB |

## One instance

Run one API container. With several, Socket.IO polling and rooms break, because a client's requests can reach different containers, and the per-visitor limits are counted in each container's memory.

## Limits of the free hosting

- A request can run for at most 5 minutes, and an idle container stops. The first request after that is slower.
- Interrupted scoring jobs are kept in the database and picked up again when a container is next awake.

## Using it for real hiring

Do not switch the demo project over. Create a new database and Vercel project, leave `DEMO_MODE` unset, and create the first administrator with `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` and `npm run seed:admin`.
