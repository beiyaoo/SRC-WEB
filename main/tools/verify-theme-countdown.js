'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict'),{spawn}=require('child_process');
const {connect,waitForDevtools}=require('./screenshot');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'src-theme-'));fs.mkdirSync(path.join(state,'config'));fs.mkdirSync(path.join(state,'data'));
 const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'../config/site.json'),'utf8'));cfg.leagues=[{id:'past',name:'已结束赛事',startsAt:'2020-01-01T12:00:00Z',registration:{}}];
 cfg.champions={main:[],fun:[]};
 fs.writeFileSync(path.join(state,'config/site.json'),JSON.stringify(cfg));fs.writeFileSync(path.join(state,'config/admin.json'),JSON.stringify({password:'theme-test',secret:'isolated-theme-test'}));
 const port=5800+Math.floor(Math.random()*70),base='http://127.0.0.1:'+port;
 const server=spawn(process.execPath,[path.join(__dirname,'../server.js')],{env:{...process.env,SRC_STATE_DIR:state,HOST:'127.0.0.1',PORT:String(port)},stdio:'ignore',windowsHide:true});
 let browser,client,cookie='',checks=0;const check=(ok,label)=>{assert.ok(ok,label);checks++;};
 async function api(route,method='GET',body){const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body?JSON.stringify(body):undefined});if(route.endsWith('/login'))cookie=r.headers.get('set-cookie').split(';')[0];return r.json();}
 async function leagues(items){const {config,revision}=await api('/api/admin/overview');config.leagues=items;check((await api('/api/admin/config','PUT',{config,revision})).ok,'保存隔离测试赛程');}
 try {
  for(let i=0;i<60;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await wait(100);}
  await api('/api/admin/login','POST',{password:'theme-test'});
  let status=await api('/api/league/status');check(status.league===null&&status.countdown.waiting&&status.countdown.targetMs===null&&!status.registration.open,'全部过期时等待新赛程且不报名旧赛事');
  await leagues([]);check((await api('/api/league/status')).countdown.waiting,'空赛程显示即将到来');
  const cdp=9700+Math.floor(Math.random()*80);
  browser=spawn('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',['--headless=new','--disable-gpu','--enable-unsafe-swiftshader','--no-sandbox','--no-first-run','--hide-scrollbars','--remote-debugging-port='+cdp,'--user-data-dir='+path.join(state,'edge'),'about:blank'],{stdio:'ignore',windowsHide:true});
  await waitForDevtools(cdp);const target=await(await fetch(`http://127.0.0.1:${cdp}/json/new?about:blank`,{method:'PUT'})).json();client=await connect(target.webSocketDebuggerUrl);
  await client.send('Page.enable');await client.send('Runtime.enable');
  const errors=[];client.on(m=>{if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);});
  const evaluate=async expression=>{const r=await client.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  const until=async expression=>{for(let i=0;i<150;i++){try{if(await evaluate(expression))return;}catch{}await wait(100);}throw Error('等待超时：'+expression);};
  const click=()=>evaluate('document.querySelector("[data-theme-toggle]").click()');
  const screenshot=async name=>fs.writeFileSync(path.join(__dirname,'../.ref/'+name+'.png'),Buffer.from((await client.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await client.send('Emulation.setDeviceMetricsOverride',{width:1363,height:871,deviceScaleFactor:1,mobile:false});
  await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await client.send('Page.navigate',{url:base+'/'});await until('document.getElementById("countdown-days")?.textContent==="即将到来"');
  check(await evaluate('document.documentElement.dataset.theme==="dark" && document.documentElement.dataset.themePreference==="system"'),'首次访问跟随系统暗色');
  check(await evaluate('getComputedStyle(document.getElementById("countdown-unit")).display==="none" && getComputedStyle(document.getElementById("countdown-timer")).display==="none" && getComputedStyle(document.getElementById("schedule")).display==="none"'),'等待状态隐藏天、时钟和空赛程');
  await click();await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
  check(await evaluate('document.documentElement.dataset.theme==="dark"'),'手动暗色覆盖系统设置');
  await client.send('Page.reload');await until('document.readyState==="complete" && document.querySelector("[data-theme-toggle]")');
  check(await evaluate('document.documentElement.dataset.themePreference==="dark"'),'刷新保留主题选择');await wait(800);await screenshot('dark-home');
  await evaluate('document.getElementById("champions").scrollIntoView({behavior:"instant"})');
  await until('document.querySelectorAll("#champion-display [data-skin-ready=true]").length===3');
  check(await evaluate('[...document.querySelectorAll("#champion-display [data-skin]")].every(n=>n.dataset.skin==="/assets/default-player-skin.png") && [...document.querySelectorAll("#champion-display .champion-id")].every(n=>n.textContent==="—")'),'没有冠军记录时三名队员显示问号皮肤且不编造 ID');
  check(await evaluate('[...document.querySelectorAll(".section-divider")].every(n=>getComputedStyle(n).backgroundImage.includes("gradient") && getComputedStyle(n.querySelector("svg")).display!=="none")'),'所有分区具有渐变及波浪衔接');
  await wait(1200);await screenshot('teal-champions-dark');
  await click();await wait(600);await screenshot('teal-champions-light');await click();await click();
  await client.send('Page.navigate',{url:base+'/games/'});await until('document.querySelector(".game-catalog") && document.querySelector("[data-theme-toggle]")');
  check(await evaluate('document.documentElement.dataset.theme==="dark" && getComputedStyle(document.body).backgroundColor==="rgb(16, 40, 43)"'),'独立页面同步暗色主题');
  await click();check(await evaluate('document.documentElement.dataset.theme==="light"'),'手动切换浅色');await click();
  await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});await until('document.documentElement.dataset.theme==="dark"');check(true,'重新跟随系统变化');
  await client.send('Page.navigate',{url:base+'/admin/'});await until('document.querySelector(".login-card [data-theme-toggle]")');check(await evaluate('document.documentElement.dataset.theme==="dark"'),'后台登录页同步暗色');await screenshot('dark-admin');
  await client.send('Page.navigate',{url:base+'/'});await until('document.getElementById("countdown-days")?.textContent==="即将到来"');
  const now=Date.now();await leagues([{id:'a',name:'第一场',startsAt:new Date(now+2000).toISOString(),registration:{}},{id:'b',name:'第二场',startsAt:new Date(now+6000).toISOString(),registration:{}}]);
  await evaluate('window.dispatchEvent(new Event("focus"))');await until('document.getElementById("countdown-league").textContent==="第一场"');
  await until('document.getElementById("countdown-league").textContent==="第二场"');check(await evaluate('!document.getElementById("countdown-unit").hidden && !document.getElementById("countdown-timer").hidden'),'到点自动显示下一场倒计时');
  check(await evaluate('/^\\d{2}:\\d{2}:\\d{2}:\\d{2}$/.test(document.getElementById("countdown-timer").textContent) && getComputedStyle(document.querySelector("#home .countdown-value")).display==="none"'),'倒计时按 天:时:分:秒 冒号显示，不再单独显示「N 天」');
  await until('document.getElementById("countdown-days").textContent==="即将到来"');check(await evaluate('document.getElementById("countdown-unit").hidden && document.getElementById("schedule").hidden'),'最后一场到点自动切换即将到来');
  for(const width of [390,320]){await client.send('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:true});await evaluate('document.getElementById("about").scrollIntoView({behavior:"instant"})');await wait(600);check(await evaluate('document.documentElement.scrollWidth<=innerWidth && document.querySelector("[data-theme-toggle]").getBoundingClientRect().right<=innerWidth'),'手机主题按钮与布局 '+width);}
  await screenshot('dark-mobile');assert.deepEqual(errors,[]);console.log('通过 '+checks+' 项倒计时边界、主题持久化、系统切换与手机布局检查。');
 }finally{client?.close();if(browser){browser.kill();spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});}server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
