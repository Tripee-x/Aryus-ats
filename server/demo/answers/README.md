# Recorded model answers for the demo

Each `<key>.json` file is the answer to one model call made while `../snapshot.json` was built: reading the job
description, building the rubric, scoring the resumes and writing the interview reports.

- **The people are fictional.** The candidates, companies and job come from `../content.js` and `../resumes`.
- **A model assistant wrote the answers** (`claude-opus-5-6`), reading each exact prompt. They did not come from the
  live provider the app uses by default. The snapshot says so: `answeredOffline: true`, with no cost recorded.
- **Everything else is the app's own code**: the prompts, answer validation, quote checks and scores.

The key is a hash of the exact prompt; `-2` and `-3` are second opinions on the same prompt. If a prompt, the job or a
resume changes, its key changes too: the build then writes the new prompt to `prompts/` (git-ignored) and waits for an
answer. Delete the answers that are no longer read.

To replay the build, use an empty, migrated scratch database and leave `DEMO_MODE` unset. It overwrites `../snapshot.json`:

```bash
cd server
node scripts/buildDemoSnapshot.js --answers demo/answers --answered-by claude-opus-5-6
```

Only the backend job was scored this way. `../snapshot-node.json` (the Node.js job) comes from the live default model,
`deepseek-flash`, and records what it cost.
