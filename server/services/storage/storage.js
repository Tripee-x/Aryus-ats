const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

/**
 * Object storage behind one interface, so another backend can replace local disk
 * without touching a caller.
 *
 * Local disk is a development implementation. Production needs real object storage:
 * resumes on a container filesystem vanish on redeploy and are not backed up.
 */
/**
 * The absolute path `key` names, or null when it is not strictly inside `root`.
 * path.relative, not a startsWith on the resolved path: "/srv/uploads-evil/x"
 * starts with "/srv/uploads", so a sibling directory sharing the root's prefix
 * would pass a bare prefix check. The root itself is not a file, so it is refused too.
 */
function insideRoot(root, key) {
  const base = path.resolve(root);
  const target = path.resolve(base, String(key ?? ''));
  const rel = path.relative(base, target);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return target;
}

const MAX_NAME = 120;

/**
 * An uploaded file's name as it goes into a key, for every driver: no path, no
 * character a URL would change, and never "..", which the key checks refuse.
 */
function storedName(fileName) {
  const name = path.basename(String(fileName || 'file')).replace(/[^\w.-]/g, '_').replace(/\.{2,}/g, '.');
  const type = path.extname(name).slice(0, 10);
  return name.length <= MAX_NAME ? name : name.slice(0, MAX_NAME - type.length).replace(/\.$/, '_') + type;
}

/** What a cleanup throws when some files stayed: how many, and how many did go. */
function cleanupError(failures, total) {
  return Object.assign(new Error(`${failures.length} of ${total} stored files could not be deleted: ${failures[0].message}`), { removed: total - failures.length });
}

function createLocalStorage({ root }) {
  return {
    driver: 'local',

    async put(buffer, { fileName, prefix = 'resumes' }) {
      const safeName = storedName(fileName);
      const key = `${prefix}/${crypto.randomUUID()}-${safeName}`;
      const target = path.join(root, key);

      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, buffer);

      // The AUTHENTICATED download route, not the world-readable static mount —
      // identical to what the Supabase driver mints, so a row is readable under
      // either driver and switching backends is a file copy, not a data rewrite.
      return { key, url: `/api/files/${key}`, bytes: buffer.length };
    },

    async get(key) {
      // Refuse anything that escapes the storage root — a key is untrusted input.
      const target = insideRoot(root, key);
      if (!target) throw new Error('Invalid storage key.');
      return fs.readFile(target);
    },

    async remove(key) {
      const target = insideRoot(root, key);
      if (!target) return;
      await fs.rm(target, { force: true });
    },

    /** Files directly under one of the app's own prefixes: [{ key, createdAt, bytes }]. */
    async list(prefix) {
      const dir = insideRoot(root, prefix);
      if (!dir) throw new Error('Invalid storage key.');
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch((err) => {
        if (err.code === 'ENOENT') return [];
        throw err;
      });
      return Promise.all(entries.filter((e) => e.isFile()).map(async (e) => {
        const { mtime, size } = await fs.stat(path.join(dir, e.name));
        return { key: `${prefix}/${e.name}`, createdAt: mtime, bytes: size };
      }));
    },

    /** Deletes what it can and returns how many. A key outside the root is left out. */
    async removeMany(keys) {
      const inside = keys.filter((key) => insideRoot(root, key));
      const results = await Promise.allSettled(inside.map((key) => this.remove(key)));
      const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
      if (failures.length) throw cleanupError(failures, inside.length);
      return inside.length;
    },
  };
}

module.exports = { createLocalStorage, storedName, cleanupError };
