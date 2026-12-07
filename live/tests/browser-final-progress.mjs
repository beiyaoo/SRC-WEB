import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {FINAL, GAMES, TEAMS} from '../public/catalog.js';
import {TEAM_IDS} from '../server/mc-sync.js';

// Optional real Edge QA. Its server, database, players and keys are disposable fixtures.
// Run directly with Node; this file is intentionally outside the *.test.* test glob.
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/1/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const directory = mkdtempSync(path.join(os.tmpdir(), 'src-final-progress-browser-'));
const apiKey = 'isolated-final-progress-ingest-key-0000';
const adminKey = 'isolated-final-progress-admin-key-0000';
const serverId = 'final-progress-fixture', runId = 'final-progress-run';
const players = TEAMS.flatMap((team, index) => Array.from({length:3}, (_, slot) => ({
  id:'00000000-0000-4000-8000-' + String(index * 3 + slot + 1).padStart(12, '0'),
  name:`Final_${index}_${slot}`, team:team.name, avatar:'black',
})));
const serverUrl = new URL('../server/server.js', import.meta.url).href;
const setup = `
  globalThis.fetch = async () => { process.stderr.write('UNEXPECTED_FINAL_PROGRESS_OUTBOUND\\n'); throw Error('Fixture external network is disabled'); };
  const {server,leagues} = await import(${JSON.stringify(serverUrl)});
  const {bindSync} = await import(${JSON.stringify(new URL('../server/mc-sync.js', import.meta.url).href)});
  const {publishRosterTeams,rosterPublication} = await import(${JSON.stringify(new URL('../server/roster-publication.js', import.meta.url).href)});
  const store = leagues.get(leagues.create({name:'Final progress fixture',teamSize:3}).id,true);
  store.applyIngest({players:${JSON.stringify(players)}});
  bindSync(store,${JSON.stringify({serverId,runId})});
  publishRosterTeams(store,{revision:rosterPublication(store).revision,batchSize:8});
  store.event.published = true;
  store.markDirty(); store.saveNow(); leagues.activeId = store.event.id; leagues.saveManifest();
  if (!server.listening) await new Promise(resolve => server.once('listening',resolve));
  process.send({port:server.address().port,eventId:store.event.id});
  process.on('message',message => { if (message === 'stop') process.emit('SIGTERM'); });
`;
const env = {...process.env};
for (const key of Object.keys(env)) if (key.startsWith('SRC_') || key.startsWith('QQ_BOT_')) delete env[key];
Object.assign(env, {
  SRC_PORT:'0', SRC_HOST:'127.0.0.1', SRC_DATA_FILE:path.join(directory,'leaderboard.json'),
  SRC_SEED:'empty', SRC_DISABLE_AUTH:'false', SRC_ADMIN_KEY:adminKey, SRC_API_KEY:apiKey,
  SRC_ADMIN_CREDENTIALS_FILE:'', SRC_ACCOUNTS_INTERNAL_URL:'', SRC_ACCOUNTS_BRIDGE_KEY:'',
  SRC_MAIN_INTERNAL_URL:'', SRC_MAIN_ORIGIN:'', SRC_REGISTRATION_INTERNAL_URL:'',
  SRC_SITE_BRIDGE_KEY:'', SRC_LIVE_PUBLIC_ORIGIN:'', SRC_MAIN_CONFIG_FILE:path.join(directory,'site.json'),
});
let child, browser, page, logs = '', startupTimer;
const checks = [], pageErrors = [];
try {
  child = spawn(process.execPath, ['--input-type=module','-e',setup], {windowsHide:true,env,stdio:['ignore','pipe','pipe','ipc']});
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const ready = await new Promise((resolve,reject) => {
    startupTimer = setTimeout(() => reject(Error('Final progress fixture startup timed out')),10000);
    child.once('message', value => { clearTimeout(startupTimer); resolve(value); });
    child.once('error', () => { clearTimeout(startupTimer); reject(Error('Could not start final progress fixture')); });
    child.once('exit', () => { clearTimeout(startupTimer); reject(Error('Final progress fixture exited before startup')); });
  });
  const origin = 'http://127.0.0.1:' + ready.port;
  const startedAt = Date.now() - 20 * 60000;
  const rounds = GAMES.slice(0,8).map((game,index) => ({
    number:index+1, gameId:game.id, multiplier:1.5, complete:true,
    startedAt:startedAt + index * 60000, completedAt:startedAt + index * 60000 + 30000,
    players:players.map((player,playerIndex) => ({id:player.id,rawScore:100 + playerIndex + index})),
    teams:TEAM_IDS.map((id,teamIndex) => ({id,rawScore:(8-teamIndex)*100+index,score:(8-teamIndex)*150+index})),
  }));
  let sequence = 0;
  const final = {teams:[TEAM_IDS[0],TEAM_IDS[1]],goals:{[TEAM_IDS[0]]:0,[TEAM_IDS[1]]:0},durationSeconds:180};
  async function sync(phase, extra = {}) {
    const packet = {schemaVersion:1,eventId:ready.eventId,serverId,runId,sequence:++sequence,
      phase,rounds,players:players.map(player => ({id:player.id,online:true})),
      remainingSeconds:30,clockRunning:true,paused:false,...extra};
    const response = await fetch(origin+'/api/v2/sync', {method:'POST',headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},
      body:JSON.stringify(packet),signal:AbortSignal.timeout(10000)});
    const body = await response.json();
    assert.equal(response.status,200,`Fixture sync ${phase} was rejected: ${body.error || response.status}`);
    assert.equal(body.sequence,sequence);
  }
  await sync('between',{clockLabel:'局间休息',remainingSeconds:75});
  browser = await chromium.launch({
    executablePath:process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,
    args:['--disable-background-networking','--no-first-run','--no-default-browser-check'],
  });
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'});
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => pageErrors.push(error.message));
  let streamRequests = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/v1/stream') streamRequests++; });
  async function noHorizontalOverflow(stage) {
    for (const width of [390,360]) {
      await page.setViewportSize({width,height:844});
      const sizes = await page.evaluate(() => ({content:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth}));
      assert.equal(sizes.content,sizes.viewport,stage+' exceeds the '+width+'px mobile viewport');
    }
    await page.setViewportSize({width:390,height:844});
  }
  async function expectTimer(minimum,maximum) {
    await page.waitForFunction(({minimum,maximum}) => {
      const text = document.querySelector('#finalCountdown')?.textContent.trim() || '';
      if (!/^\d+:\d{2}$/.test(text)) return false;
      const [m,s] = text.split(':').map(Number), seconds=m*60+s;
      return s<60 && seconds>=minimum && seconds<=maximum;
    }, {minimum,maximum});
  }
  async function expectGoals(a,b) {
    await page.waitForFunction(expected => {
      const goals = [...document.querySelectorAll('#finalPanel .final-contender strong')].map(node => Number(node.textContent));
      return goals.length===2 && goals.every((goal,index) => goal===expected[index]);
    }, [a,b]);
  }
  await page.goto(origin+'/?event='+encodeURIComponent(ready.eventId));
  await page.waitForFunction(() => document.querySelector('#connectionText').textContent === '实时连接');
  const documentMarker = await page.evaluate(() => { window.finalProgressTestDocument = crypto.randomUUID(); return window.finalProgressTestDocument; });
  const rest = page.locator('#restPanel');
  await rest.waitFor({state:'visible'});
  assert.match(await rest.locator('span').first().textContent(),/决赛前休息/);
  assert.equal(await page.locator('#finalPanel').isVisible(),false);
  await noHorizontalOverflow('the eighth-round final break');
  checks.push('eight completed games show a final break despite the legacy generic clock label');

  await sync('final-ready',{final,clockLabel:'决赛即将开始',remainingSeconds:25});
  await page.locator('#finalPanel').waitFor({state:'visible'});
  assert.equal(await rest.isVisible(),false);
  assert.match(await page.locator('#finalPanel').textContent(),new RegExp(TEAMS[0].name));
  assert.match(await page.locator('#finalPanel').textContent(),new RegExp(TEAMS[1].name));
  await page.waitForFunction(() => document.querySelector('#finalClockLabel')?.textContent.includes('距决赛开始'));
  await expectGoals(0,0); await expectTimer(14,25);
  await noHorizontalOverflow('final preparation');
  checks.push('the same page receives final-ready over SSE, hides the break and labels the preparation timer');

  await sync('final',{final,clockLabel:'决赛比赛计时',remainingSeconds:180});
  await page.waitForFunction(name => {
    const text=document.querySelector('#phaseText').textContent;
    return text.includes(name) && /决赛|进行/.test(text);
  }, FINAL.name);
  await page.waitForFunction(() => document.querySelector('#finalClockLabel')?.textContent.includes('剩余时间'));
  await expectTimer(169,180); await expectGoals(0,0);
  checks.push('regulation has the final name, remaining-time label and the authoritative 180-second timer');

  const scored = {...final,goals:{[TEAM_IDS[0]]:1,[TEAM_IDS[1]]:0}};
  await sync('final',{final:scored,clockLabel:'进球暂停',remainingSeconds:142,clockRunning:false});
  await expectGoals(1,0);
  await page.waitForFunction(() => document.querySelector('#finalClockLabel')?.textContent === '进球暂停');
  await expectTimer(142,142);
  await page.waitForTimeout(1100);
  await expectTimer(142,142);
  await sync('final',{final:scored,clockLabel:'重新开球倒计时',remainingSeconds:138,clockRunning:true});
  await page.waitForFunction(() => document.querySelector('#finalClockLabel')?.textContent === '重新开球倒计时');
  await expectTimer(127,138);
  await noHorizontalOverflow('regulation with a goal');
  checks.push('goal scores and paused/resumed clocks update through the existing SSE connection');

  const tied = {...final,goals:{[TEAM_IDS[0]]:1,[TEAM_IDS[1]]:1}};
  await sync('overtime',{final:tied,clockLabel:'加时赛',remainingSeconds:0,clockRunning:false});
  await expectGoals(1,1);
  await page.waitForFunction(() => document.querySelector('#finalPanel').textContent.includes('下一球制胜'));
  assert.doesNotMatch(await page.locator('#finalCountdown').textContent(),/^\s*00:00\s*$/);
  await page.waitForTimeout(1100);
  assert.match(await page.locator('#finalPanel').textContent(),/下一球制胜/);
  assert.doesNotMatch(await page.locator('#finalCountdown').textContent(),/^\s*00:00\s*$/);
  await noHorizontalOverflow('golden-goal overtime');
  checks.push('overtime keeps the next-goal-wins status across timer ticks instead of becoming 00:00');

  await sync('finished',{final:{...tied,goals:{[TEAM_IDS[0]]:2,[TEAM_IDS[1]]:1},winner:TEAM_IDS[0],finishedAt:Date.now()},
    remainingSeconds:0,clockRunning:false,clockLabel:'比赛结束'});
  await expectGoals(2,1);
  await page.waitForFunction(name => document.querySelector('#eventResult').textContent.includes('冠军：'+name),TEAMS[0].name);
  assert.equal(await rest.isVisible(),false);
  await noHorizontalOverflow('the confirmed final result');
  assert.equal(await page.evaluate(() => window.finalProgressTestDocument),documentMarker,'phase and score updates do not reload the document');
  assert.equal(streamRequests,1,'one actual SSE connection carries the fixture progression');
  assert.deepEqual(pageErrors,[]);
  checks.push('the authoritative winner appears without reloading, JavaScript errors or horizontal mobile overflow');
  assert.equal(logs.includes('UNEXPECTED_FINAL_PROGRESS_OUTBOUND'),false,'the fixture server never calls an external service');
  console.log(JSON.stringify({passed:true,checks:checks.length}));
} catch (error) {
  if (page && !page.isClosed()) {
    const visibleState = await page.evaluate(() => Object.fromEntries(['connectionText','pageError','phaseText','restPanel','finalPanel']
      .map(id => [id,document.getElementById(id)?.textContent?.trim() || '']))).catch(() => ({}));
    console.error(JSON.stringify({checks:checks.length,pageErrors,visibleState}));
  }
  throw error;
} finally {
  clearTimeout(startupTimer);
  await browser?.close();
  if (child?.exitCode === null && child?.signalCode === null) {
    const exited = once(child,'exit');
    child.send('stop');
    let stopTimer;
    await Promise.race([exited,new Promise(resolve => { stopTimer=setTimeout(() => { child.kill(); resolve(); },4000); })]);
    clearTimeout(stopTimer);
    if (child.exitCode === null && child.signalCode === null) await exited;
  }
  const resolved = path.resolve(directory);
  assert.equal(path.dirname(resolved),path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('src-final-progress-browser-'));
  rmSync(resolved,{recursive:true,force:true});
}
