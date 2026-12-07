'use strict';

 
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert/strict');
const {spawn} = require('child_process');
const {connect,waitForDevtools} = require('./screenshot');
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function main() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(),'src-admin-check-'));
  fs.mkdirSync(path.join(state,'config'));fs.mkdirSync(path.join(state,'data'));
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname,'../config/site.json'),'utf8'));
  fixture.champions = [];
  delete fixture.eventFlow;
  delete fixture.content.preparation;
  fixture.leagues = [{id:'test-a',name:'测试联赛 A',startsAt:'2030-10-17T19:00:00+08:00',registration:{opensAt:'',closesAt:''}},{id:'test-b',name:'测试联赛 B',startsAt:'2030-11-17T19:00:00+08:00',registration:{opensAt:'',closesAt:''}}];
  fs.writeFileSync(path.join(state,'config/site.json'),JSON.stringify(fixture));
  fs.writeFileSync(path.join(state,'config/admin.json'),JSON.stringify({password:'isolated-test-password',secret:'test-only-secret-for-isolated-server'}));
  const records = Array.from({length:32},(_,i)=>({ticket:'TEST-'+i,name:i===0?'=1+1':'测试玩家 '+i,mcId:'TestPlayer'+i,qq:'10000'+i,leagueId:i<20?'test-a':'test-b',leagueName:i<20?'测试联赛 A':'测试联赛 B',note:'测试记录',createdAt:'2026-09-26T08:00:00Z'}));
  fs.writeFileSync(path.join(state,'data/registrations.json'),JSON.stringify(records));
  const port=5480+Math.floor(Math.random()*100);
  const base='http://127.0.0.1:'+port;
  const server=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',SRC_STATE_DIR:state,SRC_LOCAL_LIVE_ORIGIN:new URL(fixture.content.live.url).origin},stdio:'ignore',windowsHide:true});
  let browser,client,cookie='',checks=0;
  const check=(value,label)=>{assert.ok(value,label);checks++;};
  async function api(route,method='GET',body) {
    const response=await fetch(base+route,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
    if(route==='/api/admin/login'&&response.ok) cookie=response.headers.get('set-cookie').split(';')[0];
    const json=await response.json();return {httpStatus:response.status,...json};
  }
  try {
    for(let i=0;i<60;i++) {try {if((await fetch(base+'/api/health')).ok)break;}catch{} await delay(100);}
    check((await api('/api/admin/overview')).httpStatus===401,'未登录无法访问后台');
    check((await api('/api/admin/skin/lookup','POST',{player:'Notch'})).httpStatus===401,'未登录无法查询皮肤');
    check((await api('/api/admin/login','POST',{password:'isolated-test-password'})).ok,'测试账户登录成功');
    check((await api('/api/admin/skin/lookup','POST',{player:'../invalid'})).httpStatus===400,'皮肤查询拒绝无效 ID');
    let overview=await api('/api/admin/overview');
    check(overview.config.eventFlow.length===4,'旧配置自动补入四条参赛说明');
    check(overview.config.champions.main.length===0&&overview.config.champions.fun.length===0,'冠军资料默认为空');
    for(const mutate of [
      cfg=>{cfg.eventFlow[0].image='javascript:alert(1)';},
      cfg=>{cfg.eventFlow[0].title='';},
      cfg=>{cfg.content.preparation.title='';},
      cfg=>{cfg.content.preparation.gamesLabel='x'.repeat(61);},
      cfg=>{cfg.leagues[0].registration={opensAt:'2030-02-02',closesAt:'2030-01-01'};},
      cfg=>{cfg.leagues[1].id=cfg.leagues[0].id;},
      cfg=>{cfg.champions={main:[{season:'测试',players:[]}],fun:[]};}
    ]) {
      const config=structuredClone(overview.config);mutate(config);
      check((await api('/api/admin/config','PUT',{config,revision:overview.revision})).httpStatus===400,'无效配置被拒绝且保留原配置');
    }
    const a=structuredClone(overview.config), b=structuredClone(overview.config);
    a.eventFlow[0].title='流程测试 A';b.eventFlow[0].title='流程测试 B';
    const concurrent=await Promise.all([api('/api/admin/config','PUT',{config:a,revision:overview.revision}),api('/api/admin/config','PUT',{config:b,revision:overview.revision})]);
    check(concurrent.filter(r=>r.httpStatus===200).length===1&&concurrent.filter(r=>r.httpStatus===409).length===1,'并发保存检测版本冲突');
    overview=await api('/api/admin/overview');
    check((await api('/api/site')).eventFlow[0].title===overview.config.eventFlow[0].title,'保存后公开接口同步流程');
    const csv=await (await fetch(base+'/api/admin/registrations.csv?league=test-a&q=TestPlayer0',{headers:{Cookie:cookie}})).text();
    check(csv.includes('TEST-0')&&!csv.includes('TEST-1')&&csv.includes("'=1+1"),'CSV 按当前条件导出并转义公式');
    console.log('后台接口校验通过，启动浏览器…');

    const cdpPort=9900+Math.floor(Math.random()*100);
    browser=spawn(process.env.EDGE_PATH||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--enable-unsafe-swiftshader','--no-sandbox','--no-first-run','--hide-scrollbars','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+path.join(state,'edge'),'about:blank'],{stdio:'ignore',windowsHide:true});
    await waitForDevtools(cdpPort);
    const target=await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`,{method:'PUT'})).json();
    client=await connect(target.webSocketDebuggerUrl);
    await client.send('Page.enable');await client.send('Runtime.enable');await client.send('Network.enable');
    const errors=[];
    client.on(message=>{if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text);});
    const evaluate=async expression=>{
      const result=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function until(expression,timeout=8000) {
      const deadline=Date.now()+timeout;
      while(Date.now()<deadline) {try {if(await evaluate(expression))return;}catch{} await delay(80);}
      throw Error('等待超时: '+expression);
    }
    async function input(selector,value) {
      await evaluate(`(()=>{const n=document.querySelector(${JSON.stringify(selector)});n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    }
    async function click(selector) {await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);}
    async function screenshot(name) {
      const result=await client.send('Page.captureScreenshot',{format:'png'});
      const output=path.join(__dirname,'../../.runtime/admin-check');
      fs.mkdirSync(output,{recursive:true});
      fs.writeFileSync(path.join(output,name+'.png'),Buffer.from(result.data,'base64'));
    }
    await client.send('Emulation.setDeviceMetricsOverride',{width:1363,height:900,deviceScaleFactor:1,mobile:false});
    await client.send('Page.navigate',{url:base+'/admin/'});
    await until('document.readyState === "complete" && document.getElementById("login-error").textContent === "请先登录"');
    await input('#password','isolated-test-password');await click('#btn-login');
    await until('!document.getElementById("app").hidden && document.querySelectorAll(".league").length === 2');
    check(await evaluate('document.querySelectorAll("[data-admin-tab]").length === 12 && document.querySelectorAll("[data-admin-panel]:not([hidden])").length === 1'),'十二个后台分区独立显示');
    await click('[data-admin-tab=flow]');
    check(await evaluate('document.querySelectorAll("[data-flow-edit]").length === 4'),'四条参赛说明可编辑');
    check(await evaluate('document.querySelectorAll("#content-preparation [data-cms-path]").length === 6'),'板块小标题、标题、引导语和三个入口文字可编辑');
    const preparation={eyebrow:'SRC / JOIN THE GAME',title:'一起上场',lead:'准备好报名资料。\n期待你的参赛。',registrationLabel:'报名说明',rulesLabel:'比赛细则',gamesLabel:'探索游戏'};
    for(const [key,value] of Object.entries(preparation))await input('[data-cms-path="content.preparation.'+key+'"]',value);
    await input('[data-flow-field=title]','已保存的参赛说明');
    await input('[data-flow-field=body]','第一段说明\n第二段说明');
    check(await evaluate('document.getElementById("flow-preview-title").textContent === "已保存的参赛说明" && !document.getElementById("btn-save").disabled'),'预览与未保存状态即时更新');
    await click('[data-admin-tab=site]');
    check(await evaluate('document.querySelectorAll(".field-group").length === 3'),'站点字段分为三个组');
    await click('[data-admin-tab=flow]');
    check(await evaluate('document.querySelector("[data-flow-field=title]").value === "已保存的参赛说明"'),'切换后台分区保留草稿');
    await evaluate('document.dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true}))');
    await until('document.getElementById("dirty").textContent.startsWith("已保存")');
    const saved=await api('/api/site');
    assert.deepEqual(saved.preparation,preparation,'板块左侧所有文字保存到公开接口');checks++;
    check(saved.eventFlow[0].title==='已保存的参赛说明'&&saved.eventFlow[0].body.includes('\n'),'快捷保存成功，正文换行保留');
    await screenshot('admin-flow-desktop');
    await click('[data-admin-tab=leagues]');
    await input('[data-field="registration.opensAt"]','2030-10-10T19:00');
    await input('[data-field="registration.closesAt"]','2030-10-01T19:00');
    await click('#btn-save');
    check(await evaluate('!document.querySelector('+JSON.stringify('[data-field="registration.closesAt"]')+').checkValidity()'),'错误的报名时间在提交前标出');
    await input('[data-field="registration.closesAt"]','2030-10-16T19:00');
    await click('#btn-save');await until('document.getElementById("dirty").textContent.startsWith("已保存")');

    await click('[data-admin-tab=flow]');
    await input('[data-flow-field=title]','网络恢复后保存');
    await client.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await click('#btn-save');await until('!document.getElementById("save-error").hidden');
    check(await evaluate('!document.getElementById("btn-save").disabled && document.querySelector("[data-flow-field=title]").value === "网络恢复后保存"'),'网络错误保留输入并允许重试');
    await client.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await click('#btn-save');await until('document.getElementById("dirty").textContent.startsWith("已保存")');
    await click('[data-admin-tab=records]');
    check(await evaluate('document.querySelectorAll("#reg-body tr").length === 15 && !document.getElementById("reg-next").disabled'),'报名记录分页');
    await input('#search','TestPlayer0');
    check(await evaluate('document.querySelectorAll("#reg-body tr").length === 1 && document.getElementById("reg-body").textContent.includes("TEST-0")'),'报名记录搜索');
    await input('#search','');
    await evaluate('document.getElementById("league-filter").value="test-b";document.getElementById("league-filter").dispatchEvent(new Event("change"))');
    check(await evaluate('document.querySelectorAll("#reg-body tr").length === 12'),'报名记录联赛筛选');
    await click('[data-admin-tab=champions]');await click('#btn-add-champions');
    await input('[data-champion-season]','组件验证用届次');
    for(let i=0;i<3;i++) {
      const prefix='[data-team=main][data-champion-player="'+i+'"] ';
      await input(prefix+'[data-champion-field=id]','TestPlayer'+i);
      await input(prefix+'[data-champion-field=skin]','/__test/skin.png');
      await input(prefix+'[data-champion-field=pose]',['fold','wave','idle'][i]);
    }
    check(await evaluate('document.querySelector("[data-team=main]").checkVisibility() && !document.querySelector(".champion-edit-b")'),'正赛与 B 赛表单分开显示');
    check(await evaluate('document.querySelector("[data-champion-field=pose]").options.length===8'),'支持八种静态姿势');
    await click('[data-champion-team-tab=fun]');
    check(await evaluate('!document.querySelector("[data-team=main]") && !document.querySelector("[data-champion-record]")'),'B 赛开始为空，不继承正赛届次');
    await click('#btn-add-champions');await input('[data-champion-season]','B 系列赛独立届次');
    await click('[data-champion-action=add-player]');
    await input('[data-team=fun] [data-champion-field=id]','TestFun');
    await input('[data-champion-field=avatar]','/__test/skin.png');
     
    const previewImage='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path fill="#e4b78e" d="M0 0h8v8H0z"/></svg>');
    let lookupMode='success', lookupRelease;
    await client.send('Fetch.enable',{patterns:[{urlPattern:'*/api/admin/skin/lookup'}]});
    client.on(message=>{
      if(message.method!=='Fetch.requestPaused'||!message.params.request.url.endsWith('/api/admin/skin/lookup'))return;
      const mode=lookupMode;
      const release=()=>client.send('Fetch.fulfillRequest',{requestId:message.params.requestId,responseCode:mode==='error'?404:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify(mode==='error'?{ok:false,message:'未找到这个玩家'}:{ok:true,name:'TestPlayer0',skin:'/__test/queried.png',avatar:'/__test/avatar.svg'})).toString('base64')});
      if(mode==='delayed')lookupRelease=release;else release();
    });
    const mainPlayer='[data-team=main][data-champion-player="0"] ';
    await click('[data-champion-team-tab=main]');
    await click(mainPlayer+'[data-skin-lookup]');
    await until('document.querySelector("[data-skin-status]").textContent.includes("已获取")');
    check(await evaluate('document.querySelector("[data-champion-field=skin]").value === "/__test/queried.png"'),'通过 ID 自动填入正赛皮肤');
    lookupMode='error';await click(mainPlayer+'[data-skin-lookup]');
    await until('document.querySelector("[data-skin-status]").textContent.includes("未找到")');
    check(await evaluate('document.querySelector("[data-champion-field=skin]").value === "/assets/default-player-skin.png"'),'查询失败使用用户提供的默认皮肤');
    lookupMode='delayed';await click(mainPlayer+'[data-skin-lookup]');
    for(let i=0;i<50&&!lookupRelease;i++)await delay(40);
    assert.ok(lookupRelease);await input(mainPlayer+'[data-champion-field=id]','ChangedPlayer');await lookupRelease();
    await until('document.querySelector("[data-skin-status]").textContent.includes("已变化")');
    check(await evaluate('document.querySelector("[data-champion-field=id]").value === "ChangedPlayer"'),'查询中修改 ID 不会被旧结果覆盖');
    await click('[data-champion-team-tab=fun]');
    lookupMode='success';await click('[data-team=fun] [data-skin-lookup]');
    await until('document.querySelector("[data-team=fun] [data-skin-status]").textContent.includes("已获取")');
    check(await evaluate('document.querySelector("[data-champion-field=avatar]").value === "/__test/avatar.svg"'),'B 赛自动填入头像');
    await evaluate('document.querySelectorAll("[data-skin-preview]").forEach(img=>{img.src='+JSON.stringify(previewImage)+';img.hidden=false;})');
    await screenshot('admin-skin-lookup');
    await client.send('Fetch.disable');
    await click('[data-champion-team-tab=main]');
    await input(mainPlayer+'[data-champion-field=id]','TestPlayer0');
    await input(mainPlayer+'[data-champion-field=skin]','/__test/skin.png');
    await click('[data-champion-team-tab=fun]');
    await input('[data-team=fun] [data-champion-field=id]','TestFun');
    await input('[data-champion-field=avatar]','/__test/skin.png');
    await click('[data-champion-team-tab=main]');
    await input('[data-team=main][data-champion-player="1"] [data-champion-field=pose]','cheer');
    await input('[data-team=main][data-champion-player="2"] [data-champion-field=pose]','salute');
    await click('[data-champion-team-tab=fun]');
    await evaluate('window.confirm=()=>true');
    await click('[data-champion-action=remove-season]');
    check(await evaluate('!document.querySelector("[data-champion-record]")'),'B 赛届次可以单独删除');
    await click('[data-champion-team-tab=main]');
    check(await evaluate('document.querySelector("[data-champion-season]").value==="组件验证用届次" && document.querySelector("[data-champion-field=id]").value==="TestPlayer0"'),'删除 B 赛届次保留正赛名称和队员');
    await click('[data-champion-team-tab=fun]');await click('#btn-add-champions');
    await input('[data-champion-season]','B 系列赛独立届次');
    await click('[data-champion-action=add-player]');
    await input('[data-team=fun] [data-champion-field=id]','TestFun');
    await input('[data-champion-field=avatar]','/__test/skin.png');
    await click('#btn-save');await until('document.getElementById("dirty").textContent.startsWith("已保存")');
    const championData=(await api('/api/site')).champions;
    check(championData.main[0].players.length===3&&championData.main[0].players[0].pose==='fold'&&championData.fun[0].players[0].id==='TestFun','三人动作和 B 赛资料保存成功');
    check(championData.main[0].players[1].pose==='cheer'&&championData.main[0].players[2].pose==='salute','新姿势通过后端校验并保存');
    check(championData.main[0].season==='组件验证用届次'&&championData.fun[0].season==='B 系列赛独立届次','两种赛事使用独立届次名称');
    overview=await api('/api/admin/overview');
    overview.config.champions.main.push({...structuredClone(championData.main[0]),season:'正赛第二届'});
    overview.config.champions.fun.push({season:'B 第二届',players:[{id:'B2',avatar:'/assets/default-player-avatar.svg'}]},{season:'B 第三届',players:[]});
    check((await api('/api/admin/config','PUT',{config:overview.config,revision:overview.revision})).ok,'保存不同数量的独立往届记录');
    const persisted=(await api('/api/admin/overview')).config.champions;
    check(persisted.main.length===2&&persisted.fun.length===3,'重新读取后正赛两届、B 赛三届分别持久保存');
    for(const width of [390,320]) {
      await client.send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});
      for(const tab of ['flow','champions','leagues','site','records','security']) {
        await click('[data-admin-tab='+tab+']');
        check(await evaluate('document.documentElement.scrollWidth <= innerWidth'),'后台 '+tab+' 在 '+width+'px 无横向溢出');
      }
    }
    await click('[data-admin-tab=flow]');await screenshot('admin-flow-mobile');
     
    const png=await evaluate(`(()=>{const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d');x.fillStyle='#497997';x.fillRect(0,0,64,64);x.fillStyle='#dfb996';x.fillRect(8,8,8,8);x.fillRect(40,16,16,16);x.fillRect(32,48,16,16);x.clearRect(32,0,32,16);x.clearRect(0,32,64,16);x.clearRect(0,48,16,16);x.clearRect(48,48,16,16);return c.toDataURL().split(',')[1];})()`);
    await client.send('Fetch.enable',{patterns:[{urlPattern:'*/__test/skin.png'}]});
    client.on(message=>{
      if(message.method!=='Fetch.requestPaused')return;
      const url=message.params.request.url;
      if(!url.includes('/__test/skin.png'))return;
      client.send('Fetch.fulfillRequest',{requestId:message.params.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'image/png'}],body:png});
    });
    console.log('后台编辑、保存、失败恢复和手机布局通过；检查开赛准备…');
    await client.send('Emulation.setDeviceMetricsOverride',{width:1363,height:815,deviceScaleFactor:1,mobile:false});
    await client.send('Page.navigate',{url:base+'/'});
    await until('document.readyState === "complete" && !!document.querySelector("[data-preparation]") && !document.documentElement.classList.contains("is-page-loading")');
    await evaluate('document.getElementById("event-flow").scrollIntoView({behavior:"instant"})');
    await until('document.querySelector(".prep-note h3").textContent === "网络恢复后保存"');
    const renderedCopy=await evaluate('({eyebrow:document.querySelector(".prep-eyebrow").textContent,title:document.getElementById("preparation-title").textContent,lead:document.querySelector(".prep-lead").textContent,...Object.fromEntries([...document.querySelectorAll("[data-preparation-label]")].map(n=>[n.dataset.preparationLabel,n.textContent]))})');
    assert.deepEqual(renderedCopy,preparation,'后台修改的全部左侧文字显示在首页');checks++;
    check(await evaluate('document.querySelector("[data-preparation-cue]").textContent === "一起上场"'),'首屏入口自动使用修改后的板块标题');
    check(await evaluate('document.querySelectorAll(".prep-note").length === 4 && [...document.querySelectorAll(".prep-note")].every(note=>!note.hidden)'),'四条后台说明在首页同时展示');
    check(await evaluate('!document.querySelector(".prep-media") && !document.querySelector("#event-flow [role=tab]")'),'未设置媒体时只展示说明文字，不生成切换控件');
    await screenshot('preparation-desktop');
    await delay(500);
    check(await evaluate('document.querySelector(".prep-note h3").textContent === "网络恢复后保存"'),'首页说明保持展示');
    await client.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await evaluate('document.getElementById("event-flow").scrollIntoView({behavior:"instant"})');
    await screenshot('preparation-mobile');
    check(await evaluate('document.documentElement.scrollWidth <= innerWidth'),'手机参赛说明无溢出');
    await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    check(await evaluate('document.querySelectorAll(".prep-note").length === 4 && [...document.querySelectorAll(".prep-note")].every(note=>!note.hidden)'),'减少动态效果时参赛说明保持展示');
    await client.send('Emulation.setDeviceMetricsOverride',{width:1363,height:815,deviceScaleFactor:1,mobile:false});
    await evaluate('document.getElementById("champions").scrollIntoView({behavior:"instant"})');
    await until('document.querySelectorAll("[data-skin-ready=true]").length === 3',20000);
    check(await evaluate('document.querySelectorAll(".champion-model[data-renderer=skin3d] canvas").length === 3 && document.querySelectorAll(".champion-fun canvas").length === 0'),'skin3d 绘制三个角色，B 赛仅头像');
    check(await evaluate('[...document.querySelectorAll(".champion-id")].every(n=>n.nextElementSibling.getBoundingClientRect().bottom<=n.getBoundingClientRect().top+1)'),'玩家 ID 显示在角色下方');
    check(await evaluate('(()=>{const card=document.querySelector(".champion-main").getBoundingClientRect(),team=document.querySelector(".champion-team").getBoundingClientRect(),players=[...document.querySelectorAll(".champion-player")].map(n=>n.getBoundingClientRect());return team.left>=card.left&&team.right<=card.right&&team.top>=card.top&&team.bottom<=card.bottom&&players.every((player,i)=>!i||players[i-1].right<=player.left);})()'),'三名角色分别显示在冠军卡片内，位置没有重叠');
    await screenshot('champion-poses-test');
    check(await evaluate('document.getElementById("champion-season").options.length===2 && document.getElementById("champion-fun-season").options.length===3'),'首页各自显示独立的届次列表');
    await evaluate('window.savedChampionCanvas=document.querySelector(".champion-model canvas");document.getElementById("champion-fun-season").value="1";document.getElementById("champion-fun-season").dispatchEvent(new Event("change"))');
    check(await evaluate('document.querySelector("#champion-fun-display").textContent.includes("B2") && document.querySelector(".champion-model canvas")===window.savedChampionCanvas && document.getElementById("champion-season").value==="0"'),'切换 B 赛只更新头像，不重建正赛角色或更改正赛届次');
    await evaluate('document.getElementById("champion-season").value="1";document.getElementById("champion-season").dispatchEvent(new Event("change"))');
    await until('document.querySelectorAll("[data-skin-ready=true]").length===3');
    check(await evaluate('document.querySelector("#champion-display").textContent.includes("正赛第二届") && document.getElementById("champion-fun-season").value==="1" && document.querySelector("#champion-fun-display").textContent.includes("B2")'),'切换正赛保留 B 赛的当前届次');

    await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
    await evaluate('window.scrollTo({top:0,behavior:"instant"})');await delay(150);
    await evaluate('document.getElementById("champion-season").dispatchEvent(new Event("change"))');
    await evaluate('window.scrollTo({top:document.querySelector(".champion-team").getBoundingClientRect().top+scrollY-innerHeight-50,behavior:"instant"})');
    await until('document.querySelectorAll("[data-renderer=skin3d]").length===3');
    check(await evaluate('!document.querySelector(".champion-team").classList.contains("is-entered")'),'角色预加载后在进入视口前保持隐藏');
    await evaluate('document.getElementById("champions").scrollIntoView({behavior:"instant"})');
    await until('document.querySelector(".champion-team").classList.contains("is-entered")');
    await delay(140);
    check(await evaluate('(()=>{const p=[...document.querySelectorAll(".champion-player")].map(n=>Number(getComputedStyle(n).opacity));return p[1]>.1&&p[0]===0&&p[2]===0;})()'),'中间玩家先入场，两侧等待');
    await until('[...document.querySelectorAll(".champion-player")].every(n=>Number(getComputedStyle(n).opacity)===1)');
    check(await evaluate('[...document.querySelectorAll(".champion-player")].every(n=>Number(getComputedStyle(n).opacity)===1)'),'两侧随后入场');
    check(await evaluate('[...document.querySelectorAll("[data-facing]")].map(n=>n.dataset.facing).join(",")==="-0.55,0,0.55"'),'三个角色分别朝左、正面、右');
    await evaluate('document.querySelector(".champion-main").dispatchEvent(new Event("pointerenter"))');
    check(await evaluate('document.querySelectorAll(".champion-fireworks i").length===54'),'悬停冠军框触发烟花');
    await delay(1800);
    check(await evaluate('!document.querySelector(".champion-fireworks")'),'烟花播放后清理');
    await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await evaluate('document.querySelector(".champion-main").click()');
    check(await evaluate('!document.querySelector(".champion-fireworks")'),'减少动态效果时不播放烟花');
    check(await evaluate('document.querySelectorAll(".champion-model canvas").length===3 && !performance.getEntriesByType("resource").some(r=>r.name.includes("/api/champion-render/"))'),'切换届次不重复创建角色，也不调用外部渲染接口');
    await client.send('Emulation.setDeviceMetricsOverride',{width:320,height:844,deviceScaleFactor:1,mobile:true});
    await delay(300);
    check(await evaluate('document.documentElement.scrollWidth<=innerWidth'),'三人队伍在手机端无溢出');
    assert.deepEqual(errors,[],'浏览器无运行异常');checks++;
    console.log('通过 '+checks+' 项后台与参赛说明检查；实际配置和报名记录未被测试修改。');
  } finally {
    if(client)client.close();
    if(browser) {browser.kill();if(browser.pid)spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});}
    server.kill();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
