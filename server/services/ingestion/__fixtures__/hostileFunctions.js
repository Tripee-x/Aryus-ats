'use strict';
// Runs only inside the worker of hostileFiles.test.js.
module.exports = {
    spin: () => { for (;;); },
    fillHeap: () => { const rows = []; for (;;) rows.push({ a: rows.length, b: `${rows.length}` }); },
    fillBuffers: async () => { const all = []; for (let i = 0; i < 40; i += 1) { all.push(new Uint8Array(20 * 1024 * 1024).fill(1)); await new Promise((r) => { setTimeout(r, 20); }); } return all.length; },
    echo: (buffer) => buffer.toString(),
    fail: () => { throw Object.assign(new Error('no'), { code: 'MINE' }); },
};
