import test from 'node:test';
import assert from 'node:assert/strict';

test('compact and dashed UUIDs share the same Live pending request and skin cache', async t => {
  const compact = 'a123456789ab4cde8123456789abcdef', dashed = 'a1234567-89ab-4cde-8123-456789abcdef';
  const texture = 'b'.repeat(64), calls = [];
  const png = Buffer.alloc(33); Buffer.from('89504e470d0a1a0a', 'hex').copy(png); png.write('IHDR', 12); png.writeUInt32BE(64, 16); png.writeUInt32BE(64, 20);
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url === 'https://sessionserver.mojang.com/session/minecraft/profile/' + compact) {
      await new Promise(resolve => setTimeout(resolve, 5));
      return Response.json({properties: [{name: 'textures', value: Buffer.from(JSON.stringify({textures: {SKIN: {url: 'http://textures.minecraft.net/texture/' + texture}}})).toString('base64')}]});
    }
    assert.equal(url, 'https://textures.minecraft.net/texture/' + texture);
    return new Response(png, {headers: {'Content-Type': 'image/png'}});
  });
  const {serveAvatar} = await import('../server/avatars.js?uuid-cache-regression');
  const request = async identity => {
    const res = {writeHead(status, headers) {this.status = status; this.headers = headers;}, end(bytes) {this.bytes = Buffer.from(bytes);}};
    await serveAvatar(identity, res); return res;
  };
  const pair = await Promise.all([request(compact), request(dashed.toUpperCase())]);
  for (const response of pair) {assert.equal(response.status, 200); assert.equal(response.headers['Content-Type'], 'image/png'); assert.deepEqual(response.bytes, png);}
  assert.equal(calls.length, 2, 'one profile lookup and one texture fetch for both UUID spellings');
  assert.deepEqual((await request(dashed.toUpperCase())).bytes, png); assert.equal(calls.length, 2, 'the following request reuses the successful Live skin');
});
