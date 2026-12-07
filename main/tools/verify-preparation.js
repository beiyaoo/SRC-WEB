'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict'),{spawn}=require('child_process');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'src-preparation-'));
  fs.mkdirSync(path.join(state,'config'));fs.mkdirSync(path.join(state,'data'));
  const config=JSON.parse(fs.readFileSync(path.join(__dirname,'../config/site.json'),'utf8'));
  fs.writeFileSync(path.join(state,'config/site.json'),JSON.stringify(config));
  fs.writeFileSync(path.join(state,'config/admin.json'),JSON.stringify({password:'preparation-test',secret:'preparation-isolated-test'}));
  const port=6200+Math.floor(Math.random()*80),base='http://127.0.0.1:'+port;
  const server=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env:{...process.env,SRC_STATE_DIR:state,HOST:'127.0.0.1',PORT:String(port),SRC_LOCAL_LIVE_ORIGIN:new URL(config.content.live.url).origin},windowsHide:true,stdio:'ignore'});
  let cookie='';
  async function api(route,method='GET',body){const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body?JSON.stringify(body):undefined});if(route.endsWith('/login'))cookie=response.headers.get('set-cookie').split(';')[0];return response.json();}
  try {
    let ready=false;for(let i=0;i<100;i++){try{ready=(await fetch(base+'/api/health')).ok;if(ready)break;}catch{}await wait(100);}assert.ok(ready,'Isolated server starts');
    const html=await(await fetch(base+'/')).text();assert.equal((html.match(/class="prep-note"/g)||[]).length,config.eventFlow.length);
    assert.doesNotMatch(html,/role="tab(?:panel|list)?"|data-flow-carousel|STAGE\s*0?[123]/);
    assert.ok((await api('/api/admin/login','POST',{password:'preparation-test'})).ok);
    let overview=await api('/api/admin/overview');
    overview.config.content.preparation={eyebrow:'SRC / <READY>',title:'准备 <一起上场>',lead:'第一行准备\n第二行准备',registrationLabel:'报名 <说明>',rulesLabel:'规则说明',gamesLabel:'游戏入口'};
    overview.config.eventFlow=[{title:'<测试标题>',body:'保存后的说明\n第二行',image:'/assets/background.jpg',icon:'',loopVideo:'/test-loop.webm'}];
    const savedConfig=await api('/api/admin/config','PUT',{config:overview.config,revision:overview.revision});assert.ok(savedConfig.ok,savedConfig.message);
    const saved=await api('/api/site');assert.equal(saved.eventFlow[0].loopVideo,'/test-loop.webm');
    assert.deepEqual(saved.preparation,overview.config.content.preparation);
    const updated=await(await fetch(base+'/')).text();assert.equal((updated.match(/class="prep-note"/g)||[]).length,1);assert.match(updated,/&lt;测试标题&gt;/);assert.match(updated,/保存后的说明\n第二行/);assert.match(updated,/data-src="\/test-loop.webm"/);
    assert.match(updated,/SRC \/ &lt;READY&gt;/);assert.match(updated,/准备 &lt;一起上场&gt;/);assert.match(updated,/第一行准备\n第二行准备/);assert.match(updated,/报名 &lt;说明&gt;/);
    overview=await api('/api/admin/overview');overview.config.eventFlow[0].loopVideo='javascript:alert(1)';assert.ok(!(await api('/api/admin/config','PUT',{config:overview.config,revision:overview.revision})).ok);
    assert.match(await(await fetch(base+'/')).text(),/data-src="\/test-loop.webm"/);
    overview=await api('/api/admin/overview');overview.config.content.preparation.eyebrow='';overview.config.content.preparation.lead='';
    assert.ok((await api('/api/admin/config','PUT',{config:overview.config,revision:overview.revision})).ok);
    const cleared=await(await fetch(base+'/')).text();assert.match(cleared,/<p class="prep-eyebrow" hidden><\/p>/);assert.match(cleared,/<p class="prep-lead" hidden><\/p>/);
    console.log('开赛准备检查通过：配置保存、服务端同步渲染、文字转义、视频配置和安全地址校验均正常。');
  } finally {server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
