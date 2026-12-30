/**
 * Builds a PostgreSQL connection URL from individual PG_* environment variables.
 * Used by prismaClient.js and by the seed scripts.
 *
 * Env vars consumed:
 *   PG_HOST, PG_PORT, PG_USER, PG_PASSWORD, PG_DATABASE, PG_SSL
 *   PG_DIRECT_PORT (optional — used by prisma/seedAdmin.js; defaults to 5432)
 *
 * Falls back to DATABASE_URL if the individual vars are not set.
 */
function buildDatabaseUrl(opts = {}) {
    // If DATABASE_URL is explicitly set, use it directly (e.g. for CI/CD)
    if (process.env.DATABASE_URL) {
        return process.env.DATABASE_URL;
    }

    const host     = process.env.PG_HOST;
    const port     = opts.direct
        ? (process.env.PG_DIRECT_PORT || '5432')
        : (process.env.PG_PORT || '5432');
    const user     = process.env.PG_USER;
    const password = process.env.PG_PASSWORD;
    const database = process.env.PG_DATABASE;
    const ssl      = process.env.PG_SSL;

    if (!host || !user || !password || !database) {
        throw new Error(
            'Missing PostgreSQL config. Set PG_HOST, PG_USER, PG_PASSWORD, PG_DATABASE in .env — or provide DATABASE_URL directly.'
        );
    }

    const params = [];
    if (ssl === 'true') params.push('sslmode=require');
    if (['6432', '6543'].includes(port) && !opts.direct) params.push('pgbouncer=true'); // see withPoolLimits

    const queryString = params.length > 0 ? `?${params.join('&')}` : '';
    const generatedUrl = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}${queryString}`;
    process.env.DATABASE_URL = generatedUrl;
    return generatedUrl;
}

/**
 * Caps one Prisma client's pool, for a database that shares few connections between
 * instances (a Supabase session pooler allows 15 in total). Prisma's default
 * is 2 x CPUs + 1 per client, and this process holds up to three clients.
 * A limit already written into the URL wins.
 *
 * A transaction pooler (PgBouncer on 6432, Supabase on 6543) gives each query whichever
 * connection is free, so Prisma must not rely on prepared statements: pgbouncer=true.
 *
 * PRISMA_CONNECTION_LIMIT   per client (main, screening)
 * PRISMA_POOL_TIMEOUT       seconds to wait for a free connection (Prisma's default is 10)
 */
function withPoolLimits(url, { limit = process.env.PRISMA_CONNECTION_LIMIT, timeout = process.env.PRISMA_POOL_TIMEOUT } = {}) {
    if (!url) return url;
    const extra = [];
    if (/:(?:6432|6543)\//.test(url) && !/[?&]pgbouncer=/.test(url)) extra.push('pgbouncer=true');
    if (Number(limit) > 0 && !/[?&]connection_limit=/.test(url)) extra.push(`connection_limit=${Number(limit)}`);
    if (Number(timeout) > 0 && !/[?&]pool_timeout=/.test(url)) extra.push(`pool_timeout=${Number(timeout)}`);
    return extra.length ? `${url}${url.includes('?') ? '&' : '?'}${extra.join('&')}` : url;
}

module.exports = { buildDatabaseUrl, withPoolLimits };
