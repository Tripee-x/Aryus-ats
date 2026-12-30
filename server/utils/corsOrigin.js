/**
 * The one origin rule for both HTTP CORS and Socket.IO CORS.
 *
 * Private-LAN origins are trusted only outside production, and ngrok tunnels
 * only outside production with ALLOW_NGROK=true.
 */

'use strict';

const FIXED_ORIGINS = ['http://localhost:5173', 'http://localhost:5000'];
const PRIVATE_LAN = /^https?:\/\/(localhost|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;
const NGROK = /^https?:\/\/.*\.ngrok(-free)?\.(app|dev|io)(:\d+)?$/;

// Vercel names the hosts a deployment answers on (no scheme). A same-origin POST
// still carries an Origin header, so they have to be on the list.
const vercelOrigins = (env) => [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]
    .filter(Boolean).map((host) => `https://${host}`);

function isAllowedOrigin(origin, env = process.env) {
    if (!origin) return true;
    if (FIXED_ORIGINS.includes(origin) || (env.CLIENT_URL && origin === env.CLIENT_URL)) return true;
    if (vercelOrigins(env).includes(origin)) return true;
    const production = env.NODE_ENV === 'production';
    if (!production && PRIVATE_LAN.test(origin)) return true;
    if (!production && env.ALLOW_NGROK === 'true' && NGROK.test(origin)) return true;
    return false;
}

// The `origin` callback shape both the cors package and Socket.IO accept.
function corsOrigin(origin, callback) {
    if (isAllowedOrigin(origin)) callback(null, true);
    else callback(new Error('Not allowed by CORS'));
}

module.exports = { isAllowedOrigin, corsOrigin };
