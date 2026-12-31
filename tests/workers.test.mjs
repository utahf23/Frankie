import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pay from '../server/worker.js';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const env = { PAYSTACK_SECRET: 'x', WEB_API_KEY: 'k', GEMINI_API_KEY: 'g', AI_FREE_DAILY: '1',
  FIREBASE_KEY: JSON.stringify({ project_id: 'p', client_email: 'a@b', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }) };
const used = {};
globalThis.fetch = async (url, o = {}) => {
  url = String(url);
  if (url.includes('accounts:lookup')) { const id = JSON.parse(o.body).idToken;
    return Response.json(id === 'bad' ? {} : { users: [{ localId: id }] }); }
  if (url.includes('oauth2')) return Response.json({ access_token: 't' });
  if (url.endsWith(':commit')) { const t = JSON.parse(o.body).writes[0].transform;
    used[t.document] = (used[t.document] || 0) + +t.fieldTransforms[0].increment.integerValue;
    return Response.json({ writeResults: [{ transformResults: [{ integerValue: String(used[t.document]) }] }] }); }
  if (url.includes('generativelanguage')) return new Response('data: {}\n');
  return new Response('', { status: 404 });
};
const call = (path, token, body, headers = {}) => pay.fetch(new Request('https://w' + path, { method: 'POST',
  headers: { ...(token && { Authorization: 'Bearer ' + token }), ...headers }, body: JSON.stringify(body) }), env, { waitUntil() {} });
const ask = { contents: [{ parts: [{ text: 'hi' }] }] };

test('rejects missing and invalid logins', async () => {
  assert.equal((await call('/ai', '', ask)).status, 401);
  assert.equal((await call('/ai', 'bad', ask)).status, 401);
});
test('daily AI cap is per user', async () => {
  assert.equal((await call('/ai', 'alice', ask)).status, 200);
  assert.equal((await call('/ai', 'alice', ask)).status, 429);
  assert.equal((await call('/ai', 'bob', ask)).status, 200);
});
test('forged webhook rejected', async () => {
  assert.equal((await call('/paystack/webhook', '', {}, { 'x-paystack-signature': 'ab' })).status, 401);
});
