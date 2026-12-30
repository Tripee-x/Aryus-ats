/**
 * Loaded ahead of every test process (npm test): a connection to anything but this
 * machine fails, so a test cannot send an email or pay for a model call by accident.
 */
'use strict';
const net = require('node:net');

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function guarded(...args) {
    // net.connect passes its already normalised arguments as one array.
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    const target = first && typeof first === 'object' ? first : { port: first, host: typeof second === 'string' ? second : undefined };
    if (!target.path && target.host && !LOCAL.has(target.host)) {
        const err = Object.assign(new Error(`Tests may not use the network: connection to ${target.host}:${target.port} blocked.`), { code: 'ENETBLOCKED' });
        console.error(err.message);
        process.nextTick(() => this.destroy(err));
        return this;
    }
    return connect.apply(this, args);
};
