// Runs `tick` again `every` milliseconds after its last answer, so two requests never overlap
// however slow the server is. A tick that throws or returns false doubles the wait, up to a
// minute, until one succeeds. Returns the function that stops it.
const LONGEST_WAIT = 60_000;

export function startPolling(tick, every, { now = false } = {}) {
    let stopped = false;
    let failures = 0;
    let timer;
    const run = async () => {
        let ok;
        try { ok = await tick(); } catch { ok = false; }
        failures = ok === false ? failures + 1 : 0;
        if (!stopped) timer = setTimeout(run, Math.min(every * 2 ** failures, LONGEST_WAIT));
    };
    if (now) run();
    else timer = setTimeout(run, every);
    return () => { stopped = true; clearTimeout(timer); };
}
