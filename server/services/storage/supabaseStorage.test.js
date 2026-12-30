const test = require('node:test');
const assert = require('node:assert/strict');
const { createSupabaseStorage, assertSafeKey, contentTypeFor } = require('./supabaseStorage');
const { createStorage } = require('./index');

const ok = (body = '') => ({
  ok: true, status: 200,
  text: async () => body,
  json: async () => JSON.parse(body || '{}'),
  arrayBuffer: async () => Buffer.from(body),
});
const fail = (status, body = 'nope') => ({
  ok: false, status,
  text: async () => body,
  json: async () => ({}),
  arrayBuffer: async () => Buffer.alloc(0),
});

/** Records every fetch it is handed, so the request itself can be asserted on. */
const spy = (responder = () => ok()) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return responder(url, init); };
  fn.calls = calls;
  return fn;
};

const storageWith = (fetchImpl) => createSupabaseStorage({
  url: 'https://proj.supabase.co', serviceKey: 'service-key', bucket: 'resumes', fetchImpl,
});

test('put uploads to the bucket and returns an authenticated URL, never a public one', async () => {
  const fetchImpl = spy();
  const result = await storageWith(fetchImpl).put(Buffer.from('%PDF-1.4 fake'), { fileName: 'ananya rao.pdf' });

  const [{ url, init }] = fetchImpl.calls;
  assert.match(url, /^https:\/\/proj\.supabase\.co\/storage\/v1\/object\/resumes\/resumes\//);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer service-key');
  assert.equal(init.headers['Content-Type'], 'application/pdf');

  // The client must never receive a bucket URL — candidate documents are read
  // through the authenticated route so access stays attributable.
  assert.match(result.url, /^\/api\/files\/resumes\//);
  assert.ok(!result.url.includes('supabase.co'));
  assert.equal(result.bytes, 13);
});

test('the key scheme matches the local driver, so a row is portable between them', async () => {
  const { key } = await storageWith(spy()).put(Buffer.from('x'), { fileName: 'my resume!.pdf' });
  // prefix/uuid-safeName, with unsafe characters replaced exactly as local does.
  assert.match(key, /^resumes\/[0-9a-f-]{36}-my_resume_\.pdf$/);
});

test('an upload never silently overwrites another candidate’s document', async () => {
  const fetchImpl = spy();
  await storageWith(fetchImpl).put(Buffer.from('x'), { fileName: 'a.pdf' });
  assert.equal(fetchImpl.calls[0].init.headers['x-upsert'], 'false');
});

test('a failed upload throws with the provider status rather than pretending it stored', async () => {
  const store = storageWith(spy(() => fail(413, 'Payload too large')));
  await assert.rejects(
    () => store.put(Buffer.from('x'), { fileName: 'a.pdf' }),
    /Supabase storage upload failed \(413\): Payload too large/
  );
});

test('get returns the bytes', async () => {
  const buf = await storageWith(spy(() => ok('resume text'))).get('resumes/abc-file.pdf');
  assert.equal(buf.toString(), 'resume text');
});

test('a missing object is a typed NOT_FOUND, so the route can 404 instead of 500', async () => {
  const store = storageWith(spy(() => fail(404)));
  await assert.rejects(() => store.get('resumes/gone.pdf'), (err) => {
    assert.equal(err.code, 'NOT_FOUND');
    return true;
  });
});

test('a key that tries to climb out of the bucket is refused', async () => {
  const store = storageWith(spy());
  for (const bad of ['../../etc/passwd', '/etc/passwd', 'resumes/../../secret', 'a\\b', '']) {
    await assert.rejects(() => store.get(bad), /Invalid storage key/);
  }
  assert.equal(spy().calls.length, 0);
});

test('remove treats an already-absent object as success', async () => {
  await storageWith(spy(() => fail(404)))
    .remove('resumes/gone.pdf'); // must not throw
  await assert.rejects(
    () => storageWith(spy(() => fail(500, 'boom'))).remove('resumes/x.pdf'),
    /Supabase storage delete failed \(500\)/
  );
});

test('signedUrl asks for a time-limited link', async () => {
  const fetchImpl = spy(() => ok(JSON.stringify({ signedURL: '/object/sign/resumes/x.pdf?token=abc' })));
  const url = await storageWith(fetchImpl).signedUrl('resumes/x.pdf', { expiresIn: 60 });

  assert.match(fetchImpl.calls[0].url, /\/storage\/v1\/object\/sign\/resumes\//);
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body), { expiresIn: 60 });
  assert.match(url, /token=abc$/);
});

test('construction refuses to start without credentials rather than failing at upload time', () => {
  assert.throws(() => createSupabaseStorage({ serviceKey: 'k' }), /SUPABASE_URL is required/);
  assert.throws(() => createSupabaseStorage({ url: 'https://x.supabase.co' }), /SERVICE_ROLE_KEY is required/);
});

test('contentTypeFor maps the formats the ingester accepts', () => {
  assert.equal(contentTypeFor('a.pdf'), 'application/pdf');
  assert.equal(contentTypeFor('a.DOCX'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.equal(contentTypeFor('a.txt'), 'text/plain');
  assert.equal(contentTypeFor('a.bin'), 'application/octet-stream');
  assert.equal(contentTypeFor(null), 'application/octet-stream');
});

// ── Driver selection ───────────────────────────────────────────────────────────
test('Supabase is selected automatically when its credentials are present', () => {
  const s = createStorage({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' });
  assert.equal(s.driver, 'supabase');
});

test('local disk is the default off a developer machine', () => {
  assert.equal(createStorage({ NODE_ENV: 'development' }).driver, 'local');
});

test('production REFUSES to fall back to local disk — a redeploy would destroy every resume', () => {
  assert.throws(
    () => createStorage({ NODE_ENV: 'production' }),
    /Refusing to use local disk storage in production/
  );
});

test('an operator who sets STORAGE_DRIVER=local explicitly is allowed to — the escape hatch works', () => {
  // The refusal message offers this exact way out, so it has to function.
  const s = createStorage({ NODE_ENV: 'production', STORAGE_DRIVER: 'local' });
  assert.equal(s.driver, 'local');
});

test('an unknown driver fails loudly instead of silently picking one', () => {
  assert.throws(() => createStorage({ STORAGE_DRIVER: 's3' }), /Unknown STORAGE_DRIVER "s3"/);
});

test('assertSafeKey accepts an ordinary key', () => {
  assert.equal(assertSafeKey('resumes/uuid-file.pdf'), 'resumes/uuid-file.pdf');
});

test('list pages through one prefix, skips folders, and returns full keys with dates', async () => {
  const at = '2026-01-02T03:04:05Z';
  const all = Array.from({ length: 501 }, (_, i) => ({ id: `id${i}`, name: `f${i}.pdf`, created_at: at, metadata: { size: 7 } }));
  all[3] = { id: null, name: 'folder' };
  const fetchImpl = spy((url, init) => { const { offset, limit } = JSON.parse(init.body); return ok(JSON.stringify(all.slice(offset, offset + limit))); });
  const files = await storageWith(fetchImpl).list('resumes');
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[0].url, 'https://proj.supabase.co/storage/v1/object/list/resumes');
  assert.equal(JSON.parse(fetchImpl.calls[0].init.body).prefix, 'resumes');
  assert.equal(files.length, 500);
  assert.deepEqual(files[0], { key: 'resumes/f0.pdf', createdAt: new Date(at), bytes: 7 });
  await assert.rejects(storageWith(spy(() => fail(500, 'down'))).list('resumes'), /list failed \(500\)/);
  await assert.rejects(storageWith(spy()).list('../other'), /Invalid storage key/);
});

test('removeMany deletes in batches and leaves out only a key outside the bucket', async () => {
  const deleted = (fetchImpl) => fetchImpl.calls.map((c) => JSON.parse(c.init.body).prefixes);
  const fetchImpl = spy();
  assert.equal(await storageWith(fetchImpl).removeMany(Array.from({ length: 501 }, (_, i) => `resumes/${i}.pdf`)), 501);
  assert.deepEqual(deleted(fetchImpl).map((keys) => keys.length), [500, 1]);
  assert.ok(fetchImpl.calls.every((c) => c.init.method === 'DELETE'));

  const mixed = spy();
  assert.equal(await storageWith(mixed).removeMany(['resumes/a.pdf', '../b.pdf', 'resumes/../c.pdf', '/d.pdf', 'resumes/x\\..\\e.pdf', '', 'resumes/f.pdf']), 2);
  assert.deepEqual(deleted(mixed), [['resumes/a.pdf', 'resumes/f.pdf']]);

  const none = spy();
  assert.equal(await storageWith(none).removeMany([]), 0);
  assert.equal(await storageWith(none).removeMany(['../b.pdf']), 0);
  assert.equal(none.calls.length, 0);
});

test('a listed file whose name holds ".." can be cleaned up, but not requested', async () => {
  const name = '0b1c-my..resume...pdf';
  const store = (fetchImpl) => storageWith(fetchImpl);
  const listed = await store(spy(() => ok(JSON.stringify([{ id: '1', name, created_at: '2026-01-02T03:04:05Z' }])))).list('resumes');
  const fetchImpl = spy();
  assert.equal(await store(fetchImpl).removeMany(listed.map((f) => f.key)), 1);
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body), { prefixes: [`resumes/${name}`] });
  for (const read of ['get', 'remove', 'signedUrl']) await assert.rejects(() => store(spy())[read](listed[0].key), /Invalid storage key/);
});

test('one file the storage refuses to delete does not keep the others', async () => {
  const gone = [];
  const fetchImpl = spy((url, init) => {
    const keys = JSON.parse(init.body).prefixes;
    if (keys.includes('resumes/bad.pdf')) return fail(400, 'Invalid key');
    gone.push(...keys);
    return ok('[]');
  });
  await assert.rejects(storageWith(fetchImpl).removeMany(['resumes/a.pdf', 'resumes/bad.pdf', 'resumes/b.pdf']), /1 of 3 .*\(400\): Invalid key/);
  assert.deepEqual(gone, ['resumes/a.pdf', 'resumes/b.pdf']);
  const down = spy(() => fail(503, 'down'));
  await assert.rejects(storageWith(down).removeMany(['resumes/a.pdf', 'resumes/b.pdf']), /503/);
  assert.equal(down.calls.length, 1, 'an outage is not retried file by file');
});

test('any uploaded name gives a key that can be read back', async () => {
  for (const fileName of ['my..resume.pdf', '....pdf', '..', '../../etc/passwd', 'C:\\docs\\..\\cv.pdf', '', null, `${'a'.repeat(400)}.pdf`, 'résumé — v2..final.docx']) {
    const fetchImpl = spy(() => ok('bytes'));
    const { key } = await storageWith(fetchImpl).put(Buffer.from('x'), { fileName });
    assert.equal(assertSafeKey(key), key, String(fileName));
    assert.match(key, /^resumes\/[0-9a-f-]{36}-[\w.-]{1,120}$/, String(fileName));
    assert.equal((await storageWith(fetchImpl).get(key)).toString(), 'bytes');
  }
  const { key } = await storageWith(spy()).put(Buffer.from('x'), { fileName: `${'a'.repeat(400)}.pdf` });
  assert.match(key, /\.pdf$/, 'a long name keeps its type');
});
