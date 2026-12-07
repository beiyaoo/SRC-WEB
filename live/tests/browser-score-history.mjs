import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {TEAMS} from '../public/teams.js';
import {createManualResultHttpFixture} from './manual-result-http-fixture.mjs';

// Optional real-browser QA with disposable data and normal administrator login.
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/1/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fixture = await createManualResultHttpFixture({multipleGames: true});
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true});
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
  const admin = await context.newPage(), publicPage = await context.newPage(), errors = [];
  for (const page of [admin, publicPage]) page.on('pageerror', error => errors.push(error.message));
  await admin.goto(fixture.origin + '/admin');
  await admin.locator('#adminKey').fill(fixture.adminKey);
  await admin.locator('#loginForm button[type=submit]').click();
  await admin.locator('#manageResult').click();
  await admin.locator('#resultForm [name=endReasonType]').selectOption('normal');
  await admin.locator('#resultForm [name=reason]').fill('Normal ending for score history fixture');
  await admin.locator('#resultSave').click();
  await admin.locator('#resultEditor').waitFor({state: 'hidden'});

  await publicPage.goto(fixture.origin + '/?event=' + fixture.info.eventId);
  const game = publicPage.locator('#historyGameSelect'), subRound = publicPage.locator('#historySubRoundSelect');
  const red = TEAMS[0].name;
  const redSeries = publicPage.locator(`[data-series="${red}"] circle`);
  const redLabel = publicPage.locator(`[data-history-team="${red}"] b`);
  const selectedPoint = publicPage.locator('.history-game-column.selected');
  const columns = publicPage.locator('.history-game-column');
  const getTitles = () => redSeries.locator('title').allTextContents();
  await game.waitFor();
  assert.deepEqual(await game.locator('option').evaluateAll(options => options.map(option => option.value)), ['', 'bunny-party', 'bunny-run']);
  assert.match((await getTitles())[1], /累计 339 分 · 本次 \+36/);
  await game.selectOption('bunny-party');
  assert.equal(await subRound.count(), 0);
  assert.equal(await columns.count(), 2);
  assert.equal(await selectedPoint.getAttribute('data-history-game'), 'bunny-party');
  assert.equal(await redLabel.textContent(), '303');

  await admin.locator('[data-tab=control]').click();
  const editor = admin.locator('#subRoundEditor');
  await editor.locator('summary').click();
  await editor.getByLabel('选择录入小回合明细的游戏').selectOption('bunny-party');
  await editor.getByRole('button', {name: '添加小回合'}).click();
  for (const [index, team] of TEAMS.entries()) {
    for (const [round, score] of [140, 0, 163 + index * 9].entries()) {
      await editor.getByLabel(`第 ${round + 1} 小回合 ${team.name} 的增量分`).fill(String(score));
    }
  }
  const save = editor.getByRole('button', {name: '保存小回合明细', exact: true});
  const response = admin.waitForResponse(result => result.url().endsWith('/sub-rounds') && result.request().method() === 'PUT');
  await save.click();
  assert.equal((await response).status(), 200);
  await subRound.waitFor();
  assert.equal(await columns.count(), 3);
  assert.match((await getTitles())[0], /累计 140 分 · 本次 \+140/);
  assert.match((await getTitles())[1], /累计 140 分 · 本次 \+0/);
  assert.match((await getTitles())[2], /累计 303 分 · 本次 \+163/);
  const y = await redSeries.evaluateAll(points => points.map(point => Number(point.getAttribute('cy'))));
  assert.ok(y[0] === y[1] && y[1] > y[2]);
  await subRound.selectOption('2');
  assert.equal(await selectedPoint.getAttribute('data-history-sub-round'), '2');
  assert.equal(await redLabel.textContent(), '140');
  assert.match(await publicPage.locator('#boardCaption').textContent(), /兔叽轰趴/);

  await publicPage.setViewportSize({width: 390, height: 844});
  await subRound.selectOption('3');
  const mobile = await publicPage.locator('.history-plot-scroll').evaluate(plot => ({
    pageWidth: document.documentElement.scrollWidth, visibleWidth: document.documentElement.clientWidth,
    plotWidth: plot.clientWidth, contentWidth: plot.scrollWidth, scrollLeft: plot.scrollLeft,
  }));
  assert.equal(mobile.pageWidth, mobile.visibleWidth);
  assert.ok(mobile.contentWidth > mobile.plotWidth && mobile.scrollLeft > 0);
  await game.selectOption('bunny-run');
  assert.equal(await subRound.count(), 0);
  assert.equal(await columns.count(), 2);
  assert.equal(await selectedPoint.getAttribute('data-history-game'), 'bunny-run');
  assert.equal(await redLabel.textContent(), '339');
  await game.selectOption('');
  assert.equal(await selectedPoint.count(), 0);
  assert.match((await getTitles())[1], /累计 339 分 · 本次 \+36/);

  await game.selectOption('bunny-party');
  await subRound.waitFor();
  await editor.getByRole('button', {name: '清除已保存明细', exact: true}).click();
  await admin.locator('#confirmAccept').click();
  await subRound.waitFor({state: 'detached'});
  assert.equal(await selectedPoint.getAttribute('data-history-game'), 'bunny-party');
  assert.match((await getTitles())[1], /累计 339 分 · 本次 \+36/);
  assert.deepEqual(errors, []);
  console.log('Score history browser checks passed: cumulative scores, sub-round selection, fallback, admin save/clear with live updates, mobile layout.');
} finally {
  await browser?.close();
  await fixture.dispose();
}
