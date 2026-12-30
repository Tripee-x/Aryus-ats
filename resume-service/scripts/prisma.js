const path = require('path');
const { spawnSync } = require('child_process');
require('../lib/env');
const result = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), ...process.argv.slice(2)], {
    cwd: path.join(__dirname, '..'), env: process.env, stdio: 'inherit', windowsHide: true,
});
if (result.error) { console.error('Unable to start Prisma CLI:', result.error.code); process.exitCode = 1; }
else process.exitCode = result.status ?? 1;
