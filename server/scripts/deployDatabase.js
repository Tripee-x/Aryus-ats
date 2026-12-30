require('dotenv').config();

const { existsSync, readdirSync } = require('fs');
const { join } = require('path');
const { spawnSync } = require('child_process');

const serverRoot = join(__dirname, '..');
const migrationsDirectory = join(serverRoot, 'prisma', 'migrations');
const prismaCli = require.resolve('prisma/build/index.js');

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function run(command, args) {
    console.log(`\n> ${[command, ...args].join(' ')}`);
    const result = spawnSync(command, args, {
        cwd: serverRoot,
        env: process.env,
        stdio: 'inherit',
    });

    if (result.error) throw result.error;
    return result.status ?? 1;
}

function hasCommittedMigrations() {
    if (!existsSync(migrationsDirectory)) return false;
    return readdirSync(migrationsDirectory, { withFileTypes: true })
        .some((entry) => entry.isDirectory());
}

async function deploySchema() {
    const migrationsExist = hasCommittedMigrations();
    const prismaArgs = migrationsExist
        ? [prismaCli, 'migrate', 'deploy']
        : [prismaCli, 'db', 'push', '--skip-generate'];

    if (!migrationsExist) {
        console.warn(
            'No committed Prisma migrations found; applying schema with `prisma db push`. ' +
            'Future deployments will automatically use `prisma migrate deploy` once migrations exist.'
        );
    }

    const maximumAttempts = Number(process.env.DB_DEPLOY_MAX_ATTEMPTS || 12);
    const retryDelayMs = Number(process.env.DB_DEPLOY_RETRY_MS || 5000);

    if (!Number.isInteger(maximumAttempts) || maximumAttempts < 1) {
        throw new Error('DB_DEPLOY_MAX_ATTEMPTS must be a positive integer.');
    }

    if (!Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
        throw new Error('DB_DEPLOY_RETRY_MS must be a non-negative number.');
    }

    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
        const status = run(process.execPath, prismaArgs);
        if (status === 0) return;

        if (attempt === maximumAttempts) {
            throw new Error(`Database schema deployment failed after ${maximumAttempts} attempts.`);
        }

        console.warn(`Database is not ready (attempt ${attempt}/${maximumAttempts}); retrying...`);
        await wait(retryDelayMs);
    }
}

async function main() {
    if (!process.env.DATABASE_URL) {
        throw new Error('DATABASE_URL is required for database deployment.');
    }

    // A migration holds one session from start to end; a transaction pooler would leave it hanging.
    if (/:(?:6432|6543)\/|[?&]pgbouncer=true/.test(process.env.DATABASE_URL)) {
        throw new Error('This DATABASE_URL is a transaction pooler. Use the session pooler or the direct URL (port 5432) for db:deploy.');
    }

    await deploySchema();

    const seeds = [
        ['prisma/seedRoles.js'],
        ['prisma/seedJobOptions.js'],
    ];

    for (const args of seeds) {
        const status = run(process.execPath, args);
        if (status !== 0) {
            throw new Error(`Seed command failed: node ${args.join(' ')}`);
        }
    }

    console.log('\nDatabase schema and master data are ready.');
}

main().catch((error) => {
    console.error('\nDatabase deployment failed:', error.message);
    process.exit(1);
});
