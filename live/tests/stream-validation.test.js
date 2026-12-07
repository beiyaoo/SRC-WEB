import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventFields, playersFields, ingestFields } from '../server/validation.js';

test('official and imported player stream URLs require complete Bilibili room addresses', () => {
  const canonical = 'https://live.bilibili.com/12345';
  const values = [canonical, ' https://live.bilibili.com/blanc/12345?from=share#ref '];
  for (const streamUrl of values) {
    assert.equal(eventFields({ streamUrl }).streamUrl, canonical);
    assert.equal(playersFields([{ name: 'PlayerOne', streamUrl }])[0].streamUrl, canonical);
  }
  for (const streamUrl of ['', '   ']) {
    assert.equal(eventFields({ streamUrl }).streamUrl, '');
    assert.equal(playersFields([{ name: 'PlayerOne', streamUrl }])[0].streamUrl, '');
  }
  const rejected = [
    'https://b23.tv/AbC', 'b23.tv/AbC', 'live.bilibili.com/12345',
    'http://live.bilibili.com/12345', 'https://bilibili.com/12345',
    'https://www.bilibili.com/video/BV123', 'https://space.bilibili.com/12345',
    'https://live.bilibili.com.evil.example/12345', 'https://live.bilibili.com:8443/12345',
    'https://name:pass@live.bilibili.com/12345', 'https://live.bilibili.com/0',
    'https://live.bilibili.com/12345/other', 12345,
  ];
  for (const streamUrl of rejected) {
    assert.throws(() => eventFields({ streamUrl }), { statusCode: 400 }, String(streamUrl));
    assert.throws(() => playersFields([{ name: 'PlayerOne', streamUrl }]), { statusCode: 400 }, String(streamUrl));
  }
});

test('score ingesters cannot set or clear official streams, while other score payloads remain valid', () => {
  for (const streamUrl of ['https://live.bilibili.com/12345', '', null]) {
    assert.throws(() => ingestFields({ event: { streamUrl }, players: [] }), { statusCode: 403 });
  }
  assert.deepEqual(ingestFields({ event: { description: '比赛简介' }, players: [] }), {
    mode: 'add', replace: false, event: { description: '比赛简介' }, players: [],
  });
  assert.deepEqual(ingestFields({ mode: 'set', players: [{ id: 'playerone', score: 50 }] }), {
    mode: 'set', replace: false, players: [{ id: 'playerone', score: 50 }],
  });
});
