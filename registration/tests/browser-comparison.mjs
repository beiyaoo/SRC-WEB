import {spawn} from 'node:child_process';
import {mkdirSync,writeFileSync,readFileSync,mkdtempSync,existsSync,readdirSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
const output = path.resolve(process.env.TEST_OUTPUT_DIR || path.join(import.meta.dirname, '../../.runtime/reports/registration/browser-comparison'));mkdirSync(output,{recursive:true});
const temporary=mkdtempSync(path.join(output,'run-')),dataDir=path.join(temporary,'data');mkdirSync(dataDir);const mailFile=path.join(temporary,'mails.jsonl');
writeFileSync(path.join(dataDir,'smtp.json'),JSON.stringify({password:'fake-test-token',publicUrl:'http://127.0.0.1'}));
let browser,server,ws,sessionId,sequence=0,base,cookie;const pending=new Map(),errors=[];let serverLog='';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function command(method,params={},root=false){const id=++sequence;return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},15000);pending.set(id,{resolve,reject,timeout});ws.send(JSON.stringify({id,method,params,...(!root&&sessionId?{sessionId}:{})}));});}
async function evaluate(expression){const r=await command('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function waitFor(expression){for(let i=0;i<120;i++){if(await evaluate(expression))return;await delay(100);}throw Error('UI timeout: '+expression);}
async function navigate(url){await command('Page.navigate',{url});await waitFor('document.readyState==="complete"');}
const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const fill=(selector,value)=>evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
async function screenshot(name){await delay(200);const r=await command('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});writeFileSync(path.join(output,name+'.png'),Buffer.from(r.data,'base64'));}
async function call(route,method='GET',value,auth=cookie){const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',...(auth?{cookie:auth}:{})},...(value?{body:JSON.stringify(value)}:{})});const d=await r.json();return {status:r.status,data:d,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function ok(route,method='GET',value,auth){const r=await call(route,method,value,auth);assert.ok(r.status<300,JSON.stringify({route,...r}));return r.data;}
function answers(form,name){return Object.fromEntries(form.questions.filter(q=>q.enabled).map(q=>[q.id,q.id==='mc_username'?name:q.id==='contact_email'?'123456@qq.com':q.type==='rating'?5:q.type==='checkbox'?q.options:q.type==='radio'?q.options[0]:'UI 测试回答']));}
try{
  server=spawn(process.execPath,['--import','./tests/profile-fixture.mjs','--import','./tests/mail-fixture.mjs','server.mjs'],{windowsHide:true,env:{...process.env,PORT:'0',HOST:'127.0.0.1',DATA_DIR:dataDir,ADMIN_PASSWORD:'Browser-Test-123456',TEST_MAIL_FILE:mailFile},stdio:['ignore','pipe','pipe']});
  server.stderr.on('data',d=>serverLog+=d);base=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error(serverLog||'server timeout')),12000);server.stdout.on('data',d=>{serverLog+=d;const m=d.toString().match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0]);}});server.once('error',reject);});
  cookie=(await call('/api/auth/login','POST',{password:'Browser-Test-123456'},'')).cookie;
  await ok('/api/admin/mail','PUT',{publicUrl:base});
  browser=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+path.join(temporary,'edge-profile'),'about:blank'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const debug=await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('browser timeout')),20000);browser.stderr.on('data',d=>{const m=d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m){clearTimeout(t);resolve(m[1]);}});browser.once('error',reject);});
  ws=new WebSocket(debug);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails);if(m.method==='Page.javascriptDialogOpening')void command('Page.handleJavaScriptDialog',{accept:true,promptText:m.params.type==='prompt'?'蓝队':undefined});const p=pending.get(m.id);if(!p)return;clearTimeout(p.timeout);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);});
  const t=await command('Target.createTarget',{url:'about:blank'},true);sessionId=(await command('Target.attachToTarget',{targetId:t.targetId,flatten:true},true)).sessionId;await command('Page.enable');await command('Runtime.enable');await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  let form=await ok('/api/admin/form'),round=form.round.id;
  const other=await ok('/api/admin/rounds','POST',{title:'其他届次'});
  const local=new DatabaseSync(path.join(dataDir,'registration.sqlite'));
  const names=[];
  function add(index,roundId=round){
    const name='Long_Player_'+String(index).padStart(4,'0'),id='SRC-'+crypto.randomUUID().replaceAll('-','').slice(0,12).toUpperCase();
    const a=answers(form,name);a.pvp=index%11;a.message=index===0?'第一行，含逗号\n第二行 "引用"':'报名留言 '+index;
    local.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(id,name,JSON.stringify(a),JSON.stringify(form.questions),form.revision,new Date(1800000000000+index*1000).toISOString(),new Date().toISOString(),crypto.randomUUID(),roundId,crypto.randomUUID(),index===0?'=HYPERLINK("test")':'分队备注');
    if(roundId===round)names.push(name);return id;
  }
  const badgeId=add(0);for(let i=1;i<18;i++)add(i);add(99,other.round.id);local.close();
  await navigate(base+'/admin?round='+round);await waitFor('!!document.querySelector("#login-form")');await fill('[name=password]','Browser-Test-123456');await click('#login-form button[type=submit]');await waitFor('document.querySelectorAll(".comparison-table tbody tr[data-comparison-player]").length===18');
  await evaluate('document.querySelector(".comparison-panel").scrollIntoView({block:"start",behavior:"instant"})');await screenshot('01-完整答案表');
  assert.ok(await evaluate('document.querySelector(".comparison-table tbody tr").getBoundingClientRect().height<200'));await click('.comparison-long-answer summary');assert.ok(await evaluate('document.querySelector(".comparison-long-answer").open'));await click('.comparison-long-answer summary');
  await click('.comparison-columns summary');await click('[data-columns=skills]');
  assert.equal(await evaluate(`!!document.querySelector('.comparison-table th[data-column-id="q:pvp"]')`),true);
  assert.equal(await evaluate(`!!document.querySelector('.comparison-table th[data-column-id="q:contact_email"]')`),false);
  await click('[data-sort="q:pvp"]');await waitFor(`document.querySelector('th[data-column-id="q:pvp"]').getAttribute('aria-sort')==='ascending'`);
  assert.equal(await evaluate(`document.querySelector('.comparison-table tbody td[data-column-id="q:pvp"]').textContent`),'0');
  await click('[data-sort="q:pvp"]');await waitFor(`document.querySelector('th[data-column-id="q:pvp"]').getAttribute('aria-sort')==='descending'`);
  assert.equal(await evaluate(`document.querySelector('.comparison-table tbody td[data-column-id="q:pvp"]').textContent`),'10');
  await fill('#page-size','15');await waitFor('document.querySelectorAll(".comparison-table tbody tr[data-comparison-player]").length===15');
  await evaluate('document.querySelector(".comparison-scroll").scrollLeft=1000');await screenshot('02-分队常用列排序');
  const downloads=path.join(temporary,'downloads');mkdirSync(downloads);await command('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads},true);
  await click('#export');let csv;for(let i=0;i<100;i++){const name=readdirSync(downloads).find(n=>n.endsWith('.csv'));if(name){csv=readFileSync(path.join(downloads,name),'utf8');break;}await delay(100);}assert.ok(csv,'CSV downloaded');
  for(const name of names)assert.ok(csv.includes(name),'export includes all pages '+name);assert.ok(!csv.includes('Long_Player_0099'));assert.ok(!csv.includes('@qq.com'));assert.match(csv,/'=HYPERLINK/);
  await click('#export-all');let allCsv;for(let i=0;i<100;i++){const name=readdirSync(downloads).find(n=>n.includes('全部列')&&n.endsWith('.csv'));if(name){allCsv=readFileSync(path.join(downloads,name),'utf8');break;}await delay(100);}assert.ok(allCsv);assert.match(allCsv,/@qq.com/);assert.match(allCsv,/第二行 ""引用""/);
  await fill('#search','Long_Player_0001');await waitFor('document.querySelectorAll(".comparison-table tbody tr[data-comparison-player]").length===1');assert.equal(await evaluate('document.querySelector("[data-comparison-player]").dataset.comparisonPlayer'),'Long_Player_0001');
  await fill('#search','');await waitFor('document.querySelectorAll(".comparison-table tbody tr[data-comparison-player]").length===15');
  await command('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await evaluate('document.querySelector(".comparison-scroll").scrollIntoView({block:"center",behavior:"instant"})');assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'),false);await screenshot('03-手机表格');
  await command('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
  form=await ok('/api/admin/form?round='+round);form.settings.open=false;await ok('/api/admin/form?round='+round,'PUT',form);
  await click('[data-tab=roster]');await waitFor('document.querySelectorAll("[data-player-id]").length===18');
  await evaluate(`document.querySelector('[data-player-id="${badgeId}"]').scrollIntoView({block:'center',behavior:'instant'})`);
  const visibleName=await evaluate(`(()=>{const card=document.querySelector('[data-player-id="${badgeId}"]'),name=card.querySelector('strong'),avatar=card.querySelector('img'),r=card.getBoundingClientRect(),n=name.getBoundingClientRect(),a=avatar.getBoundingClientRect();return {name:name.textContent,nameRight:n.right,cardRight:r.right,avatarRight:a.right,nameLeft:n.left};})()`);
  assert.equal(visibleName.name,'Long_Player_0000');assert.ok(visibleName.nameRight<=visibleName.cardRight);assert.ok(visibleName.nameLeft>=visibleName.avatarRight);
   
  await evaluate(`(()=>{const card=document.querySelector('[data-player-id="${badgeId}"]');card.addEventListener('dragstart',event=>{const original=event.dataTransfer.setDragImage.bind(event.dataTransfer);event.dataTransfer.setDragImage=(element,x,y)=>{window.__badgeDragImage={player:element.dataset.playerId,name:element.querySelector('strong')?.textContent,avatar:!!element.querySelector('img')};original(element,x,y);};},{capture:true});})()`);
  const points=await evaluate(`(()=>{const a=document.querySelector('[data-player-id="${badgeId}"] strong').getBoundingClientRect(),b=document.querySelector('[data-zone="team:0"] .zone-place').getBoundingClientRect();return {sx:a.x+a.width/2,sy:a.y+a.height/2,tx:b.x+b.width/2,ty:b.y+b.height/2};})()`);
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:points.sx,y:points.sy});await command('Input.dispatchMouseEvent',{type:'mousePressed',x:points.sx,y:points.sy,button:'left',clickCount:1});
  for(let i=1;i<=12;i++)await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:points.sx+(points.tx-points.sx)*i/12,y:points.sy+(points.ty-points.sy)*i/12,button:'left',buttons:1});
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',x:points.tx,y:points.ty,button:'left',buttons:1});await command('Input.dispatchMouseEvent',{type:'mouseReleased',x:points.tx,y:points.ty,button:'left',clickCount:1});
  await waitFor(`!!document.querySelector('[data-zone="team:0"] [data-player-id="${badgeId}"]')`);
  assert.deepEqual(await evaluate('window.__badgeDragImage'),{player:badgeId,name:'Long_Player_0000',avatar:true});await screenshot('04-头像姓名整牌拖动');
  await click('#save-roster');await waitFor('document.querySelector("#toast").textContent.includes("分队草稿已保存")');await click('[data-tab=submissions]');await waitFor('document.querySelectorAll(".comparison-table tbody tr[data-comparison-player]").length===15');assert.equal(await evaluate('document.querySelector("#page-size").value'),'15');await fill('#search','Long_Player_0000');await waitFor(`document.querySelector('[data-comparison-player="Long_Player_0000"] [data-column-id="team"]')?.textContent==='红队'`);
  assert.deepEqual(errors,[]);writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,checks:['all answer columns and selectable columns','global numeric sort with zero','search and 15-row pagination','CSV actual download exports all 18 filtered players across pages','edition isolation','CSV quoting, multiline answers and formula protection','draft team shown in table','390px mobile table scrolling','16-character MC name fully visible beside avatar','native name drag uses complete badge image and saves team'],mailMode:'no email sent'},null,2));console.log('Comparison and player badge browser verification passed: '+output);
}catch(e){console.error(serverLog);if(ws&&sessionId){try{await screenshot('FAILED');console.error(await evaluate('document.body.innerText'));}catch{}}throw e;}finally{if(ws){try{await command('Browser.close',{},true);}catch{}ws.close();}if(browser&&browser.exitCode===null)browser.kill();if(server&&server.exitCode===null)server.kill();}
