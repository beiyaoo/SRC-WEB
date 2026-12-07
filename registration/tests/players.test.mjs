import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createPlayers, createProfileLookup } from '../lib/players.mjs';

test('profile lookup validates official data, caches by name and distinguishes missing from outage', async () => {
  let count = 0;
  const lookup = createProfileLookup(async url => {
    count++; assert.equal(url, 'https://api.minecraftservices.com/minecraft/profile/lookup/name/Notch');
    return Response.json({ id: '069a79f444e94726a5befca90e38aaf5', name: 'Notch' });
  });
  const [a,b] = await Promise.all([lookup('Notch'), lookup('notch')]);
  assert.deepEqual(a,b); assert.equal(count,1); assert.equal(a.uuid,'069a79f4-44e9-4726-a5be-fca90e38aaf5');
  await assert.rejects(lookup('../bad'), { status: 400 });
  await assert.rejects(createProfileLookup(async () => new Response('', { status: 404 }))('Missing'), { status: 404 });
  for (const response of [new Response('', { status: 429 }), Response.json({ id: a.uuid, name: 'Notch' }), Response.json({ id: '0'.repeat(32), name: 'SomeoneElse' }), new Response('x'.repeat(16385))]) {
    await assert.rejects(createProfileLookup(async () => response)('Notch'), { status: 503 });
  }
});

