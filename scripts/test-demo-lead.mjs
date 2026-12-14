// Run with node --experimental-strip-types scripts/test-demo-lead.mjs. No network calls.
import assert from 'node:assert/strict';
import handler from '../netlify/functions/demo-lead.mts';

const env = { DEMO_LEAD_LIVE_WRITES: 'true', AIRTABLE_TOKEN: 'test', WEBSITE_LEAD_ALERT_KEY: 'test', WEBSITE_LEAD_ALERT_URL: 'https://alerts.test' };
globalThis.Netlify = { env: { get: key => env[key] } };
const id = 'rec12345678901234';
const alerts = [];
const writes = [];
let saved;
let failure;
globalThis.fetch = async (url, init) => {
  if (url === env.WEBSITE_LEAD_ALERT_URL) {
    alerts.push(JSON.parse(init.body).text);
    return Response.json({ ok: true });
  }
  assert.match(url, /^https:\/\/api\.airtable\.com\//);
  if (!init.method) return Response.json({ fields: saved });
  const data = JSON.parse(init.body);
  const fields = data.fields ?? data.records[0].fields;
  writes.push(fields);
  if (failure) return Response.json({ error: { type: 'UNAUTHORIZED' } }, { status: 401 });
  if (fields.fld1BEG7NC7uQqe7g.length > 1)
    return Response.json({ error: { type: 'INVALID_MULTIPLE_CHOICE_OPTIONS' } }, { status: 422 });
  saved = fields;
  return Response.json(data.fields ? { id } : { records: [{ id }] });
};
const submit = extra => handler(new Request('https://studio.localpros.co.za/api/demo-lead', {
  method: 'POST', headers: { Origin: 'https://studio.localpros.co.za' },
  body: JSON.stringify({ kind: 'lead', page: 'social', plan: 'social', offer: 'examples', steps: ['number', 'requested'],
    mode: 'manual', name: 'Test', price: 'R2,000 a month', whatsApp: '0821234567', ...extra }),
}));
const { record } = await (await submit()).json();
assert.equal(record.id, id);
assert.equal(writes.length, 2);
assert.deepEqual(saved.fld1BEG7NC7uQqe7g, ['Website']);
assert.match(saved.fld6jS3UgLGgbQfGG, /social media posting page/);
assert.doesNotMatch(saved.fld6jS3UgLGgbQfGG, /hosting/);
assert.equal(alerts.length, 1);
assert.match(alerts[0], /Send examples of posts/);
const update = await submit({ recordId: id, pass: record.pass, mode: 'google', name: 'Test Business', placeId: 'place' });
assert.equal(update.status, 200);
assert.equal(saved.fldVq7icFoFqUiyhk, 'Test Business');
assert.equal(writes.length, 4);
assert.equal((await submit({ recordId: id, pass: 'invalid' })).status, 403);
failure = true;
assert.equal((await submit()).status, 502);
assert.equal(writes.length, 5);
assert.match(alerts.at(-1), /Not saved to Airtable/);
console.log('Lead create, update, source fallback, authentication and failure alert passed.');
