'use strict';
/**
 * SIGTERM / SIGINT: hand back the queue's leases first (it is what another
 * instance is waiting for), then close connections, then exit. The host allows
 * about 30 s; a hang anywhere is cut off well before that.
 */
const FORCE_EXIT_MS = 20 * 1000;
const DRAIN_MS = 5 * 1000;

function createShutdown({ queue, httpServer, io, disconnect, exit = process.exit, forceExitMs = FORCE_EXIT_MS, drainMs = DRAIN_MS }) {
    let started = false;
    return async function shutdown(signal) {
        if (started) return;
        started = true;
        console.log(`[shutdown] ${signal}: releasing work and closing`);
        setTimeout(() => exit(1), forceExitMs).unref();
        try {
            const released = await queue().shutdown();
            if (released) console.log(`[shutdown] ${released} running job(s) handed back to the queue`);
        } catch (err) {
            console.error('[shutdown] could not release the queue, its leases will expire instead:', err && err.message);
        }
        // Requests already being answered get a few seconds; sockets and idle connections do not.
        await Promise.race([
            new Promise((resolve) => { io.close(() => resolve()); httpServer.closeIdleConnections?.(); }),
            new Promise((resolve) => { setTimeout(resolve, drainMs).unref?.(); }),
        ]);
        httpServer.closeAllConnections?.();
        await disconnect().catch((err) => console.error('[shutdown] disconnect failed:', err && err.message));
        exit(0);
    };
}

function installShutdown({ httpServer, io }) {
    const shutdown = createShutdown({
        httpServer, io,
        queue: () => require('./jobs').getScoringQueue(),
        disconnect: () => Promise.all([
            require('../utils/prismaClient').$disconnect(),
            require('./screeningBridge').getServices().db.$disconnect(),
        ]),
    });
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { createShutdown, installShutdown };
