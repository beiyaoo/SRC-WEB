import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bilibiliPlayer, usesBilibiliMobilePlayer} from '../public/bilibili.js';
import {PlayerStreamsView} from '../public/player-streams.js';

const iphone = {userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1', platform: 'iPhone', maxTouchPoints: 5};
const desktop = {userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36', platform: 'Win32', maxTouchPoints: 0};

test('mobile detection selects real phone and tablet browser capabilities without treating narrow desktop windows as mobile', () => {
  assert.equal(usesBilibiliMobilePlayer(iphone), true);
  assert.equal(usesBilibiliMobilePlayer({userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 Chrome/142 Mobile Safari/537.36'}), true);
  assert.equal(usesBilibiliMobilePlayer({userAgent: 'Reduced browser user agent', userAgentData: {mobile: true}}), true);
  assert.equal(usesBilibiliMobilePlayer({userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18 Safari/605.1.15', platform: 'MacIntel', maxTouchPoints: 5}), true, 'iPadOS can use a desktop-style Safari UA');
  for (const value of [desktop, {...desktop, maxTouchPoints: 10}, {userAgentData: {mobile: false}}, {platform: 'MacIntel', maxTouchPoints: 0}, null, undefined]) {
    assert.equal(usesBilibiliMobilePlayer(value), false);
  }
});

test('mobile room embeds use the official mobileV3 endpoint and preserve muted playback and native fullscreen', () => {
  const mobile = new URL(bilibiliPlayer('12345678901234567890', {mobile: true}));
  assert.equal(mobile.origin, 'https://www.bilibili.com');
  assert.equal(mobile.pathname, '/blackboard/live/live-mobile-playerV3.html');
  assert.deepEqual(Object.fromEntries(mobile.searchParams), {roomId: '12345678901234567890', danmaku: '0', autoplay: '1', mute: '1', fullscreen: '1'});
  assert.equal(mobile.searchParams.has('cid'), false);
  for (const value of ['', '0', 'room', '123&roomId=456', 'https://live.bilibili.com/123', 123, null]) assert.equal(bilibiliPlayer(value, {mobile: true}), null);
});

test('existing one-argument desktop embeds retain the documented activity player URL and controls', () => {
  assert.equal(bilibiliPlayer('12345'), bilibiliPlayer('12345', {mobile: false}));
  const url = new URL(bilibiliPlayer('12345'));
  assert.equal(url.pathname, '/blackboard/live/live-activity-player.html');
  assert.deepEqual(Object.fromEntries(url.searchParams), {cid: '12345', mute: '1', recommend: '0', sendpanel: '0', danmaku: '0', logo: '1'});
  assert.equal(url.searchParams.has('roomId'), false);
});

test('each stream view chooses its device player once, so orientation or viewport changes do not reload the iframe mode', t => {
  const saved = new Map(['navigator', 'location', 'window'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const registered = [];
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: iphone});
  Object.defineProperty(globalThis, 'location', {configurable: true, value: {search: ''}});
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {innerWidth: 390, addEventListener: name => registered.push(name)}});
  t.after(() => {for (const [name, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];});
  const host = {addEventListener() {}};
  const view = new PlayerStreamsView(host);
  assert.equal(view.mobilePlayer, true);
  window.innerWidth = 844;
  assert.equal(view.mobilePlayer, true, 'landscape phones keep the same selected player');
  assert.equal(registered.includes('resize'), false, 'resizing is handled by CSS, without URL changes');
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: desktop});
  window.innerWidth = 320;
  const narrowDesktop = new PlayerStreamsView(host);
  assert.equal(narrowDesktop.mobilePlayer, false);
  assert.equal(view.mobilePlayer, true, 'an existing view does not change its URL mode after creation');
});
