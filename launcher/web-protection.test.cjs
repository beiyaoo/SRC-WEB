'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { LoginThrottle, ProtectedAssets, blockedAsset } = require('./web-protection.cjs');

test('account attempts are bounded across IPs, persist after restart, and expire', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-login-test-'));
  const stateFile = path.join(directory, 'limits.json'); let now = 100;
  try {
    let throttle = new LoginThrottle({ stateFile, clock: () => now });
    for (let i = 0; i < 10; i++) throttle.begin('ip-' + i, 'account');
    assert.throws(() => throttle.begin('fresh-ip', 'account'), error => error.status === 429 && error.retryAfter === 900);
    assert.doesNotThrow(() => throttle.begin('fresh-ip', 'other-account').success());
    assert.ok(!fs.readFileSync(stateFile, 'utf8').includes('account'));
    throttle = new LoginThrottle({ stateFile, clock: () => now });
    assert.throws(() => throttle.begin('fresh-ip', 'account'), { status: 429 });
    now += 900000;
    assert.doesNotThrow(() => throttle.begin('fresh-ip', 'account').success());
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('IP limits apply across accounts and concurrent reservations cannot exceed the cap', () => {
  const throttle = new LoginThrottle({ accountLimit: 3, ipLimit: 4 });
  const attempt = throttle.begin('one-ip', 'first'); attempt.success(); attempt.success();
  for (let i = 0; i < 4; i++) throttle.begin('one-ip', 'account-' + i);
  assert.throws(() => throttle.begin('one-ip', 'new-account'), { status: 429 });
  for (let i = 0; i < 3; i++) throttle.begin('different-ip-' + i, 'parallel-account');
  assert.throws(() => throttle.begin('new-ip', 'parallel-account'), { status: 429 });
});

test('successful attempts do not consume failures and bounded storage refuses new keys', () => {
  const throttle = new LoginThrottle({ maxKeys: 4, accountLimit: 2 });
  for (let i = 0; i < 20; i++) throttle.begin('ip', 'good').success();
  assert.equal(throttle.entries.size, 0);
  throttle.begin('a', 'a'); throttle.begin('b', 'b');
  assert.throws(() => throttle.begin('c', 'c'), { status: 429 });
  assert.throws(() => throttle.begin('d', 'a'), { status: 429 });
});

test('hidden files, source maps, backups, Windows stream and path aliases are blocked', () => {
  for (const value of ['/.env', '/.git/config', '/js/app.js.map', '/app.js.bak', '/app.js.', '/app.js:$DATA', '/src/app.js', '/config/password.json', '/a/../app.js', '/a\\..\\app.js']) assert.equal(blockedAsset(value), true, value);
  for (const value of ['/js/app.js', '/masthead.css', '/vendor/LICENSE.txt', '/assets/src-logo.png', '/site-links.json']) assert.equal(blockedAsset(value), false, value);
});

test('static loader serves only matching protected output and refuses missing/stale assets', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'src-assets-test-'));
  try {
    const publicDir = path.join(directory, 'public'), outputDir = path.join(directory, '.protected-assets');
    fs.mkdirSync(publicDir); fs.mkdirSync(outputDir);
    const source = path.join(publicDir, 'app.js'), output = path.join(outputDir, 'app.js');
    fs.writeFileSync(source, 'const longVariable = 42;'); fs.writeFileSync(output, 'const a=42;');
    const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const assets = new ProtectedAssets(publicDir);
    assert.throws(() => assets.resolve(source), { status: 503 });
    fs.writeFileSync(path.join(outputDir, 'manifest.json'), JSON.stringify({ files: { 'app.js': { sourceHash: hash(source), outputHash: hash(output) } } }));
    assert.equal(assets.resolve(source), output);
    assert.equal(assets.resolve(source), output);
    fs.writeFileSync(source, 'const editedSource = 43;');
    assert.throws(() => assets.resolve(source), { status: 503 });
    fs.writeFileSync(source, 'const longVariable = 42;');
    fs.writeFileSync(output, 'const injected=999;');
    assert.throws(() => assets.resolve(source), { status: 503 });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
