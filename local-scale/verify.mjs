import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const proxy = 'http://127.0.0.1:8180';
const replicas = new Map([
  ['api-1', 'http://127.0.0.1:8181'],
  ['api-2', 'http://127.0.0.1:8182'],
  ['api-3', 'http://127.0.0.1:8183'],
]);

async function request(base, path, status, options) {
  const response = await fetch(base + path, { redirect: 'error', signal: AbortSignal.timeout(10000), ...options });
  assert.equal(response.status, status, `${base}${path}`);
  const instance = response.headers.get('X-Instance-Id');
  assert.ok(replicas.has(instance), `Unrecognized X-Instance-Id from ${base}`);
  return response;
}

const postJson = (body, extraHeaders) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...extraHeaders },
  body: JSON.stringify(body),
});

for (const [id, base] of replicas) {
  const response = await request(base, '/health', 200);
  assert.equal(response.headers.get('X-Instance-Id'), id);
  const health = await response.json();
  assert.equal(health.checks.database.status, 'Healthy');
  assert.equal(health.checks.file_storage.status, 'Healthy');
}

const routed = new Set();
for (let i = 0; i < 9; i++) {
  const response = await request(proxy, '/api/documents?pageSize=1', 200);
  routed.add(response.headers.get('X-Instance-Id'));
  await response.json();
}
assert.deepEqual(routed, new Set(replicas.keys()));
console.log('Healthy replicas and proxy routing:', [...routed].sort().join(', '));

const first = replicas.get('api-1');
const second = replicas.get('api-2');
const third = replicas.get('api-3');
const login = await request(first, '/api/auth/login', 200, postJson({
  username: 'local-admin',
  password: 'matharchive-local-only',
}));
const admin = { Authorization: 'Bearer ' + (await login.json()).token };
const bytes = Buffer.from('%PDF-1.4\n% Synthetic MathArchive local-scale probe\n%%EOF\n');
const form = new FormData();
form.set('title', 'Local scaling probe');
form.set('topic', 'Synthetic test data');
form.set('documentType', 'Formula');
form.set('grade', '7');
form.set('file', new Blob([bytes], { type: 'application/pdf' }), 'local-scale.pdf');

const upload = await request(second, '/api/admin/documents', 201, { method: 'POST', headers: admin, body: form });
assert.equal(upload.headers.get('X-Instance-Id'), 'api-2');
const { id } = await upload.json();
let cleanupStatus;
try {
  for (const base of [...replicas.values(), proxy]) {
    const audit = await request(base, '/api/admin/storage/audit', 200, { headers: admin });
    await audit.json();
    const detail = await request(base, '/api/documents/' + id, 200);
    assert.equal((await detail.json()).id, id);
    const download = await request(base, '/api/documents/' + id + '/download', 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  }
} finally {
  cleanupStatus = await fetch(proxy + '/api/admin/documents/' + id, {
    method: 'DELETE', headers: admin, signal: AbortSignal.timeout(10000),
  }).then(response => response.status, error => error.message);
}
assert.equal(cleanupStatus, 204, 'Synthetic document cleanup');
await request(third, '/api/documents/' + id, 404);
console.log('Shared document metadata and bytes, admin JWT, and document deletion verified.');

const suffix = [...randomBytes(10)].map(byte => String.fromCharCode(97 + byte % 26)).join('');
const studentHeaders = { Origin: proxy, 'X-Student-Request': '1' };
const registration = await request(third, '/api/students/register', 200, postJson({
  firstName: 'Synthetic',
  lastName: 'Replica' + suffix,
  grade: 7,
  pin: 'Matematyka29',
  confirmPin: 'Matematyka29',
}, studentHeaders));
const { id: studentId } = await registration.json();
const cookie = registration.headers.getSetCookie()
  .find(value => value.startsWith('matharchive.student='))?.split(';')[0];
assert.ok(cookie, 'Replica did not issue a local student session cookie');
const student = { Cookie: cookie };
for (const base of [...replicas.values(), proxy]) {
  const me = await request(base, '/api/students/me', 200, { headers: student });
  assert.equal((await me.json()).id, studentId);
}
await request(proxy, '/api/students/logout', 204, { method: 'POST', headers: { ...studentHeaders, ...student } });
await request(first, '/api/students/me', 401, { headers: student });
console.log('Student cookie accepted by all replicas and the proxy; logout revoked the shared session.');
