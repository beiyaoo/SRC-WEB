import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AvatarResolver } from '../server/avatars.js';
import { parsePlayerCSV } from '../public/csv.js';
import { playersFields } from '../server/validation.js';
import Store from '../server/store.js';

test('CSV preserves quoted commas and escapes and rejects malformed rows', () => {
  const rows = parsePlayerCSV('\uFEFFname,team,score\r\nSteve,"Red, Team",42\r\nAlex,"The ""Blue""",0');
  assert.equal(rows[0].team, 'Red, Team'); assert.equal(rows[1].team, 'The "Blue"');
  assert.throws(() => parsePlayerCSV('name,team\nSteve,red,extra'));
  assert.throws(() => parsePlayerCSV('name,score\nSteve,NaN'));
  assert.throws(() => playersFields([{ name: 'Steve', stats: JSON.parse('{"__proto__":1}') }]), /字段名/);
});
test('Missing accounts, missing skins, upstream errors and unsafe texture URLs cannot produce default heads', async () => {
  const invalid = new AvatarResolver(() => { throw new Error('must not fetch'); });
  assert.equal(await invalid.resolve('not a name'), null);
  const absent = new AvatarResolver(async () => new Response('', { status: 404 }));
  await assert.rejects(() => absent.resolve('Unknown'));
  const noSkin = new AvatarResolver(async () => Response.json({ properties: [] }));
  assert.equal(await noSkin.resolve('a'.repeat(32)), null);
  let calls = 0;
  const unsafe = new AvatarResolver(async () => { calls++; return Response.json({ properties: [{ name: 'textures', value: Buffer.from(JSON.stringify({ textures: { SKIN: { url: 'http://127.0.0.1/private' } } })).toString('base64') }] }); });
  assert.equal(await unsafe.resolve('a'.repeat(32)), null); assert.equal(calls, 1);
  const timeout = new AvatarResolver(async () => { throw new DOMException('Timed out', 'TimeoutError'); });
  await assert.rejects(() => timeout.resolve('Steve'), { name: 'TimeoutError' });
});
test('Valid skin is obtained only from the verified texture host', async () => {
  const png = Buffer.alloc(24); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.writeUInt32BE(64, 16); png.writeUInt32BE(64, 20);
  const visited = [];
  const resolver = new AvatarResolver(async (url, options) => {
    visited.push(url); assert.equal(options.redirect, 'error'); assert.ok(options.signal);
    if (url.includes('api.mojang.com')) return Response.json({ id: 'a'.repeat(32) });
    if (url.includes('sessionserver')) return Response.json({ properties: [{ name: 'textures', value: Buffer.from(JSON.stringify({ textures: { SKIN: { url: 'http://textures.minecraft.net/texture/abcdef' } } })).toString('base64') }] });
    return new Response(png, { headers: { 'content-type': 'image/png' } });
  });
  assert.deepEqual(await resolver.resolve('Steve'), png); assert.equal(visited[2], 'https://textures.minecraft.net/texture/abcdef');
});
test('Offline sweep and reset broadcast all affected player IDs', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'src-live-store-'));
  const store = new Store({ dataFile: path.join(folder, 'test.json'), seed: 'empty' }); store.load();
  store.applyIngest({ players: [{ name: 'One', online: true, ts: 1 }, { name: 'Two', online: true, ts: 1 }] });
  let patch; store.on('update', value => { patch = value; });
  store.sweepOffline(); assert.equal(patch.players.length, 2); assert.ok(patch.players.every(p => p.online === false));
  store.reset(); assert.deepEqual(patch.removed.sort(), ['one', 'two']); store.saveNow(); clearTimeout(store._saveTimer);
});
