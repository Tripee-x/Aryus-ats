/**
 * Storage driver selection.
 *
 * One place decides where candidate documents live, so no caller has to know. The
 * choice is made by environment, not by code, because it genuinely differs per
 * deployment: local disk is right on a laptop and is data loss on a container host
 * (see the warning in storage.js: a redeploy wipes the volume while the database
 * row still claims the file exists).
 *
 * In production an unconfigured boot fails loudly rather than defaulting to local disk.
 */

'use strict';

const path = require('path');
const { createLocalStorage } = require('./storage');
const { createSupabaseStorage } = require('./supabaseStorage');

/**
 * @param {object} [env]      process.env by default
 * @param {string} [rootDir]  base directory for the local driver
 */
function createStorage(env = process.env, rootDir = path.join(__dirname, '..', '..')) {
  const explicit = String(env.STORAGE_DRIVER || '').trim().toLowerCase();
  const hasSupabase = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  const driver = explicit || (hasSupabase ? 'supabase' : 'local');

  if (driver === 'supabase') {
    return createSupabaseStorage({
      url: env.SUPABASE_URL,
      serviceKey: env.SUPABASE_SERVICE_ROLE_KEY,
      bucket: env.SUPABASE_STORAGE_BUCKET || 'resumes',
    });
  }

  if (driver !== 'local') {
    throw new Error(`Unknown STORAGE_DRIVER "${driver}". Use "local" or "supabase".`);
  }

  // Only when local was chosen by default. An operator who set STORAGE_DRIVER=local
  // has stated they know, typically because a persistent volume is mounted, and
  // the escape hatch the message offers has to actually work.
  if (!explicit && String(env.NODE_ENV || '').toLowerCase() === 'production') {
    throw new Error(
      'Refusing to use local disk storage in production: a container redeploy destroys every '
      + 'uploaded resume while the database still references it. Set SUPABASE_URL and '
      + 'SUPABASE_SERVICE_ROLE_KEY, or set STORAGE_DRIVER=local explicitly if this host has a '
      + 'persistent volume mounted at uploads/.'
    );
  }

  return createLocalStorage({ root: path.join(rootDir, 'uploads') });
}

module.exports = { createStorage };
