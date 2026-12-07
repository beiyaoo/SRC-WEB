import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {createManualResultHttpFixture} from './manual-result-http-fixture.mjs';

// Optional real-browser QA. Uses an isolated fixture and normal administrator login.
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'C:/Users/1/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const output=path.resolve(import.meta.dirname,'../../.runtime/manual-result-edit-review');mkdirSync(output,{recursive:true});
const fixture=await createManualResultHttpFixture();
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.EDGE_PATH||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),errors=[];
  await context.route('**/*',route=>new URL(route.request().url()).origin===fixture.origin?route.continue():route.abort());
  const admin=await context.newPage(),publicPage=await context.newPage();
  for(const page of [admin,publicPage])page.on('pageerror',error=>errors.push(error.message));
  await admin.goto(fixture.origin+'/admin');await admin.locator('#adminKey').fill(fixture.adminKey);await admin.locator('#loginForm button[type=submit]').click();
  await admin.waitForFunction(name=>document.querySelector('#adminEventName').textContent===name,fixture.info.name);
  await publicPage.goto(fixture.origin+'/?event='+fixture.info.eventId);await publicPage.waitForFunction(()=>document.querySelector('#eventSelectedName').textContent==='Result correction fixture');
  assert.equal(await publicPage.locator('#scoreHistory').isVisible(),false);
  assert.match(await publicPage.locator('#eventResult').textContent(),/赛事已结束 · 技术性故障/);
  assert.match(await publicPage.locator('#gameSpotlight').textContent(),/比赛已结束.*技术性故障/s);
  const checks=[];
  const updates=[['normal',''],['custom','现场电力中断，赛事另行安排。'],['custom',''],['system-fault',''],['normal','']];
  for(const [index,[type,note]]of updates.entries()){
    await admin.locator('#manageResult').click();await admin.locator('#resultEditor').waitFor({state:'visible'});
    const select=admin.locator('#resultForm [name=endReasonType]');assert.equal(await select.isDisabled(),false);
    assert.deepEqual(await select.locator('option').evaluateAll(options=>options.map(option=>option.value)),['normal','system-fault','custom']);
    assert.doesNotMatch(await admin.locator('#resultTypeHint').textContent(),/已锁定/);
    await select.selectOption(type);
    assert.match(await admin.locator('#resultTypeHint').textContent(),type==='normal'?/展示本届赛后图表/:/不展示本届赛后图表/);
    const publicNote=admin.locator('#resultForm [name=publicEndNote]');
    assert.equal(await publicNote.isVisible(),type==='custom');
    if(type==='custom'){
      assert.equal(await publicNote.inputValue(),index===2?updates[1][1]:'');
      await publicNote.fill(note);
    }
    if(index===0)await admin.screenshot({path:path.join(output,'editable-ending-desktop.png'),fullPage:true});
    const winner=admin.locator('#resultForm [name=winner]');if(index>=3)await winner.selectOption({index:2});
    if(type==='custom')await winner.selectOption({index:0});
    const privateReason='Isolated browser ending correction '+index;
    await admin.locator('#resultForm [name=reason]').fill(privateReason);
    const outgoing=admin.waitForRequest(request=>request.method()==='PATCH'&&request.url().endsWith('/result'));
    await admin.locator('#resultSave').click();
    const request=(await outgoing).postDataJSON();
    assert.equal(request.endReasonType,type);
    assert.equal(request.publicEndNote,type==='custom'?note:undefined);
    await admin.waitForFunction(()=>!document.querySelector('#resultEditor').open);
    await publicPage.waitForFunction(visible=>document.querySelector('#scoreHistory').hidden===!visible,type==='normal');
    const response=await fetch(fixture.origin+'/api/v1/admin/events/'+fixture.info.eventId+'/result',{headers:{Authorization:'Bearer '+fixture.adminKey}}),saved=await response.json();
    assert.equal(saved.reasonType,type);assert.equal(saved.hideScoreHistory,type!=='normal');
    assert.equal(saved.publicEndNote,note);
    const outcome=type==='custom'?'自定义结束':type==='system-fault'?'技术性故障':'冠军：';
    await publicPage.waitForFunction(text=>document.querySelector('#eventResult').textContent.includes(text),outcome);
    if(type!=='normal'){
      const resultCard=publicPage.locator('#gameSpotlight');
      await publicPage.waitForFunction(({outcome,note})=>{
        const card=document.querySelector('#gameSpotlight');
        return card.textContent.includes(outcome)&&(note?card.textContent.includes(note):!card.textContent.includes('现场电力中断'));
      },{outcome,note});
      assert.doesNotMatch(await resultCard.textContent(),/冠军待确认|Isolated browser ending correction/);
      if(note){
        await publicPage.setViewportSize({width:390,height:844});
        const bounds=await resultCard.locator('.winner-card-note').boundingBox();
        assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390);
        await publicPage.setViewportSize({width:1440,height:1000});
      }
    }
    const snapshot=await fetch(fixture.origin+'/api/v1/leaderboard?eventId='+fixture.info.eventId).then(response=>response.json());
    assert.equal(snapshot.event.tournament.final.finishedAt,fixture.info.finishedAt);
    assert.equal(JSON.stringify(snapshot).includes(privateReason),false);
    checks.push(type+' ending is editable, saved and reflected by the open public page without reloading');
  }
  await publicPage.screenshot({path:path.join(output,'normal-ending-public-chart.png'),fullPage:true});
  await admin.setViewportSize({width:390,height:844});await admin.locator('#manageResult').click();await admin.locator('#resultEditor').waitFor({state:'visible'});
  assert.equal(await admin.locator('#resultForm [name=endReasonType]').isDisabled(),false);
  const bounds=await admin.locator('#resultEditor').boundingBox();assert.ok(bounds.x>=0&&bounds.width<=390);
  await admin.screenshot({path:path.join(output,'editable-ending-mobile.png'),fullPage:true});checks.push('the editable result dialog fits a 390px viewport');
  assert.deepEqual(errors,[]);checks.push('no browser JavaScript exceptions');
  writeFileSync(path.join(output,'browser-result.json'),JSON.stringify({passed:true,checks},null,2));
  console.log(JSON.stringify({passed:true,checks:checks.length,output}));
}finally{await browser?.close();await fixture.dispose();}
