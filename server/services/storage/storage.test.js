const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const { createLocalStorage } = require('./storage');

// A sibling directory whose name merely starts with the root's ("uploads-evil"
// next to "uploads") is outside the root. A bare startsWith on the resolved
// path would let it through, because "/x/uploads-evil/..." starts with "/x/uploads".
async function fixture() {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'storage-test-'));
    const root = path.join(base, 'uploads');
    const sibling = path.join(base, 'uploads-evil');
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(sibling, { recursive: true });
    await fs.writeFile(path.join(sibling, 'secret.txt'), 'outside the root');
    return { base, root, sibling };
}

test('get refuses a key that resolves into a sibling directory sharing the root prefix', async () => {
    const { base, root } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        await assert.rejects(() => storage.get('../uploads-evil/secret.txt'), /Invalid storage key/);
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});

test('remove leaves a file in a sibling directory sharing the root prefix alone', async () => {
    const { base, root, sibling } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        await storage.remove('../uploads-evil/secret.txt');
        assert.equal(await fs.readFile(path.join(sibling, 'secret.txt'), 'utf8'), 'outside the root');
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});

test('a key inside the root still round-trips through put, get and remove', async () => {
    const { base, root } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        const { key } = await storage.put(Buffer.from('resume bytes'), { fileName: 'cv.pdf' });
        assert.equal((await storage.get(key)).toString(), 'resume bytes');
        await storage.remove(key);
        await assert.rejects(() => storage.get(key), /ENOENT/);
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});

test('the root itself and a parent escape are both refused', async () => {
    const { base, root } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        await assert.rejects(() => storage.get('../uploads-evil'), /Invalid storage key/);
        await assert.rejects(() => storage.get('..'), /Invalid storage key/);
        await assert.rejects(() => storage.get(''), /Invalid storage key/);
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});

test('list and removeMany work on one prefix and stay inside the root', async () => {
    const { base, root, sibling } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        const a = await storage.put(Buffer.from('a'), { fileName: 'a.pdf', prefix: 'resumes' });
        const b = await storage.put(Buffer.from('b'), { fileName: 'b.pdf', prefix: 'resumes' });
        await storage.put(Buffer.from('c'), { fileName: 'c.pdf', prefix: 'documents' });
        const listed = await storage.list('resumes');
        assert.deepEqual(listed.map((f) => f.key).sort(), [a.key, b.key].sort());
        assert.ok(listed.every((f) => f.createdAt instanceof Date && f.bytes === 1));
        assert.deepEqual(await storage.list('never-used'), []);
        await assert.rejects(() => storage.list('../uploads-evil'), /Invalid storage key/);
        await storage.removeMany([a.key, '../uploads-evil/secret.txt']);
        assert.deepEqual((await storage.list('resumes')).map((f) => f.key), [b.key]);
        assert.equal(await fs.readFile(path.join(sibling, 'secret.txt'), 'utf8'), 'outside the root');
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});

test('a name with ".." is stored under a plain key, and one bad key does not stop a cleanup', async () => {
    const { base, root } = await fixture();
    try {
        const storage = createLocalStorage({ root });
        const { key } = await storage.put(Buffer.from('a'), { fileName: 'my..resume.pdf' });
        assert.match(key, /-my\.resume\.pdf$/);
        await fs.writeFile(path.join(root, 'resumes', 'old..name.pdf'), 'b');
        await fs.mkdir(path.join(root, 'resumes', 'folder'));
        await assert.rejects(storage.removeMany(['../uploads-evil/secret.txt', 'resumes/folder', key, 'resumes/old..name.pdf']), /1 of 3/);
        assert.deepEqual(await storage.list('resumes'), []);
        const again = await storage.put(Buffer.from('a'), { fileName: 'a.pdf' });
        assert.equal(await storage.removeMany([again.key, '../uploads-evil/secret.txt']), 1);
    } finally {
        await fs.rm(base, { recursive: true, force: true });
    }
});
