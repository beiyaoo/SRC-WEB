'use strict';

 
const {spawn} = require('child_process');
const path = require('path');
const os = require('os');
const assert = require('assert/strict');
const {connect, waitForDevtools} = require('./screenshot');
const BASE = process.env.SITE_URL || 'http://127.0.0.1:5173';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const port = 9770 + Math.floor(Math.random()*150);
  const browser = spawn(process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',[
    '--headless=new','--disable-gpu','--enable-unsafe-swiftshader','--no-sandbox','--no-first-run','--hide-scrollbars','--disable-extensions',
    '--remote-debugging-port='+port,'--user-data-dir='+path.join(os.tmpdir(),'src-site-check-'+Date.now()),'about:blank'
  ],{stdio:'ignore',windowsHide:true});
  let client;
  const failures=[];
  let assertions=0;
  function check(pass,label) { assert.ok(pass,label); assertions++; }
  try {
    console.log('启动浏览器检查…');
    await waitForDevtools(port);
    console.log('浏览器已连接，加载站点…');
    const target=await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();
    client=await connect(target.webSocketDebuggerUrl);
    client.on(message=>{
      if(message.method==='Runtime.exceptionThrown') failures.push(message.params.exceptionDetails.text);
      if(message.method==='Network.responseReceived' && message.params.response.status>=400) {
        const response=message.params.response;
        failures.push(response.url+' '+response.status);
      }
    });
    await client.send('Page.enable'); await client.send('Runtime.enable'); await client.send('Network.enable');
    await client.send('Page.addScriptToEvaluateOnNewDocument',{source:`document.addEventListener('DOMContentLoaded',()=>{
      window.__entryLoading = document.documentElement.classList.contains('is-page-loading');
      window.__entryLoaderVisible = !!document.getElementById('page-loader') && getComputedStyle(document.getElementById('page-loader')).visibility === 'visible';
    });`});
    const evaluate=async expression=>{
      const result=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function until(expression) {
      const deadline=Date.now()+8000;
      while(Date.now()<deadline) {
        try { if(await evaluate(expression)) return; } catch {   }
        await delay(100);
      }
      throw Error('等待超时: '+expression);
    }
    async function go(route) {
      await client.send('Page.navigate',{url:BASE+route});
      await until('location.href === '+JSON.stringify(BASE+route)+' && document.readyState === "complete" && !!document.getElementById("section-nav")');
      await until('!document.documentElement.classList.contains("is-page-loading") && !document.documentElement.classList.contains("is-page-entering")');
      await delay(180);
    }
    async function size(width,height) { await client.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<700}); }
    await size(1440,900);
    await go('/');
    console.log('检查主页与分区…');
    await until('document.getElementById("countdown-days").textContent !== "--"');
    await until('getComputedStyle(document.getElementById("section-nav")).visibility === "visible"');
    check(await evaluate('getComputedStyle(document.getElementById("section-nav")).visibility === "visible"'),'首页页眉直接显示导航菜单');
    check(await evaluate('document.querySelectorAll("#home .actions .btn").length === 3'),'保留主页三个入口');
    check(await evaluate('window.__entryLoading && window.__entryLoaderVisible'),'首次打开显示加载转场');
    check(await evaluate('getComputedStyle(document.getElementById("page-loader")).visibility === "hidden"'),'加载完成后遮罩退出');
    check(await evaluate('getComputedStyle(document.body).backgroundColor === "rgb(243, 252, 252)"'),'主页使用蓝绿色主题');
    check(await evaluate('new Set([...document.querySelectorAll(".content-section")].map(n=>getComputedStyle(n).backgroundColor)).size === 4'),'内容板块保留各自色块');
    check(await evaluate('document.querySelectorAll(".section-divider").length === 7 && [...document.querySelectorAll(".section-divider")].every(n=>n.querySelectorAll("svg path").length===2)'),'所有板块之间有三色波浪过渡');
    check(await evaluate('!document.querySelector(".flow-footer") && document.querySelectorAll(".champion-team .champion-player").length === 3'),'移除轮播小字并保留三人冠军空位');
    check(await evaluate('getComputedStyle(document.getElementById("topbar")).backdropFilter.includes("blur") && getComputedStyle(document.getElementById("topbar")).backgroundColor.includes("0.88")'),'顶部导航半透明磨砂');
    const homeNoticeTitles=await evaluate('[...document.querySelectorAll("#notices .notice-card h3")].map(n=>n.textContent)');
    await go('/#games');
    check(await evaluate('document.getElementById("topbar").getBoundingClientRect().bottom <= 0'),'下滑后页眉离开视野');
    const hover=await evaluate(`(() => {
      const row=document.querySelector('.marquee-row');
      for(const card of row.querySelectorAll('a')) {
        const r=card.getBoundingClientRect(); const x=r.left+r.width/2, y=r.top+r.height/2;
        if(x>40 && x<innerWidth-40 && y>130 && y<innerHeight-40 && document.elementFromPoint(x,y)?.closest('.marquee-row')===row) return {x,y};
      }
    })()`);
    check(!!hover,'滚动行有可交互的 Logo');
    await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:hover.x,y:hover.y});
    await delay(180);
    const states=await evaluate('[...document.querySelectorAll(".marquee-track")].map(n=>getComputedStyle(n).animationPlayState)');
    check(states[0]==='paused' && states[1]==='running' && states[2]==='running','悬停只暂停所在行');
    const before=await evaluate('[...document.querySelectorAll(".marquee-track")].map(n=>n.getAnimations()[0].currentTime)');
    await delay(220);
    const after=await evaluate('[...document.querySelectorAll(".marquee-track")].map(n=>n.getAnimations()[0].currentTime)');
    check(Math.abs(after[0]-before[0])<2 && after[1]>before[1] && after[2]>before[2],'当前行停止位移，其他行继续滚动');
    console.log('滚动行悬停检查通过，检查跨页跳转…');
    await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:10,y:20});
    await delay(100);
    check(await evaluate('[...document.querySelectorAll(".marquee-track")].every(n=>getComputedStyle(n).animationPlayState === "running")'),'鼠标移出后恢复');
    await evaluate('document.querySelector("[data-marquee-toggle]").click()');
    check(await evaluate('[...document.querySelectorAll(".marquee-track")].every(n=>getComputedStyle(n).animationPlayState === "paused")'),'暂停按钮适用于全部行');
    await evaluate('document.querySelector("[data-marquee-toggle]").click()');
    await evaluate('document.querySelector('+JSON.stringify('.marquee-card[href="/games/weapon-brawl/"]')+').click()');
    check(await evaluate('document.documentElement.classList.contains("is-page-loading") && document.documentElement.classList.contains("is-page-leaving")'),'点击游戏后先显示加载转场');
    await until('location.pathname === "/games/weapon-brawl/" && document.readyState === "complete"');
    check(await evaluate('document.getElementById("page-title").textContent === "萝械乱斗"'),'Logo 打开对应的独立介绍');
    check(await evaluate('document.body.textContent.includes("420→348→288→240→204→168→132→96") && document.body.textContent.includes("2250")'),'保留文档计分数值');
    await evaluate('history.back()');
    await until('location.hash === "#games" && document.readyState === "complete"');
    await until('!document.documentElement.classList.contains("is-page-loading")');
    check(await evaluate('!document.documentElement.classList.contains("is-page-leaving")'),'浏览器后退后页面可见');
    await evaluate('document.querySelector("[data-nav=notices]").click()');
    await until('location.pathname === "/notices/" && document.readyState === "complete"');
    check(await evaluate('!document.getElementById("home") && document.getElementById("page-title").textContent === "通知公告"'),'导航打开独立栏目页');
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".notice-card h3")].map(n=>n.textContent)'),homeNoticeTitles); assertions++;
    check(await evaluate('[...document.querySelectorAll(".notice-cover")].every(n=>getComputedStyle(n).backgroundImage.includes("/assets/background.jpg"))'),'公告使用主页背景');
    await evaluate('document.querySelector(".notice-cover").click()');
    await until('location.pathname === "/notices/rules/" && document.readyState === "complete"');
    check(await evaluate('document.getElementById("page-title").textContent === "活动规则"'),'公告进入对应详情');
    await go('/games/bunny-party/');
    check(await evaluate('document.querySelectorAll(".minigame-section").length === 3'),'兔叽轰趴保留三个子游戏');
    check(await evaluate('document.querySelector("#mirror-build .minigame-title").textContent === "镜像像镜" && document.querySelector("#mirror-build img").complete'),'镜像像镜的介绍和 Logo 位于兔叽轰趴内部');
    await client.send('Page.navigate',{url:BASE+'/games/mirror-build/'});
    await until('location.pathname === "/games/bunny-party/" && location.hash === "#mirror-build" && document.readyState === "complete" && !document.documentElement.classList.contains("is-page-loading")');
    await delay(700);
    check(await evaluate('document.getElementById("mirror-build").getBoundingClientRect().top >= document.getElementById("topbar").getBoundingClientRect().bottom'),'旧地址进入兔叽轰趴且子游戏标题不被导航遮挡');
    await go('/games/');
    check(await evaluate('document.querySelectorAll(".catalog-card").length === 11 && document.querySelectorAll(".category-group").length === 5'),'11 个主游戏按五类分组');
    check(await evaluate('![...document.querySelectorAll(".catalog-card,.marquee-card")].some(n=>n.pathname === "/games/mirror-build/")'),'主列表和滚动行均不再单列镜像像镜');
    for (const [category,count] of [['PVP对战类',3],['跑酷与移动类',3],['团队与策略类',3],['综合趣味类',1],['决胜游戏',1]]) {
      await evaluate('document.querySelector('+JSON.stringify('[data-game-filter="'+category+'"]')+').click()');
      check(await evaluate('document.querySelectorAll(".category-group:not([hidden]) .catalog-card").length === '+count+' && document.querySelectorAll(".category-group:not([hidden])").length === 1'),category+' 筛选结果正确');
    }
    await evaluate('document.querySelector("[data-game-filter=all]").click()');
    check(await evaluate('document.querySelectorAll(".category-group:not([hidden]) .catalog-card").length === 11'),'全部游戏恢复所有分类');
    await go('/games/ingredient-delivery/');
    check(await evaluate('document.querySelectorAll(".rule-section .pending-copy").length === 2'),'文档空缺规则明确待补充');
    for(const width of [927,390,320]) {
      await size(width,844);
      for(const route of ['/games/','/games/bunny-party/','/notices/','/about/']) {
        await go(route);
        check(await evaluate('document.documentElement.scrollWidth <= innerWidth'),route+' 在 '+width+'px 无横向溢出');
        check(await evaluate('getComputedStyle(document.body).backgroundColor === "rgb(243, 252, 252)"'),route+' 底色为蓝绿色色');
        check(await evaluate('[...document.querySelectorAll(".section-nav-link")].every(n=>{const r=n.getBoundingClientRect();return r.left>=0 && r.right<=innerWidth;})'),'四个导航在 '+width+'px 完整可见');
      }
    }
    await client.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await go('/games/');
    check(await evaluate('[...document.querySelectorAll(".marquee-track")].every(n=>getComputedStyle(n).animationName === "none")'),'减少动态效果时停止自动滚动');
    check(await evaluate('[...document.querySelectorAll(".marquee-group[aria-hidden=true]")].every(n=>getComputedStyle(n).display === "none")'),'减少动态效果时隐藏重复内容');
    check(await evaluate('!window.__entryLoading && getComputedStyle(document.getElementById("page-loader")).display === "none"'),'减少动态效果时跳过转场');
    await go('/');
    check(await evaluate('document.querySelectorAll(".site-footer").length===1 && document.querySelectorAll(".footer-community a").length===2 && document.querySelectorAll(".footer-directory nav").length===1'),'首页有独立设计的社区入口与横向页尾导航');
    await until('document.querySelector("[data-footer-link=bilibili]").hasAttribute("href")');
    check(await evaluate('document.querySelector("[data-footer-link=bilibili]").href===document.getElementById("btn-bilibili-top").href'),'收尾社区链接与后台配置同步');
    await evaluate('document.getElementById("site-footer").scrollIntoView({behavior:"instant"})');
    check(await evaluate('document.documentElement.scrollWidth<=innerWidth'),'手机收尾区域无横向溢出');
    await evaluate('document.querySelector(".footer-bottom a").click()');
    await until('scrollY<10');
    check(true,'收尾返回顶部按钮可用');
    await client.send('Emulation.setScriptExecutionDisabled',{value:true});
    await client.send('Page.navigate',{url:BASE+'/games/'});
    await delay(800);
    await client.send('Emulation.setScriptExecutionDisabled',{value:false});
    check(await evaluate('getComputedStyle(document.getElementById("page-loader")).visibility === "hidden" && document.querySelectorAll(".category-group:not([hidden]) .catalog-card").length === 11'),'脚本关闭时内容可访问且不被遮罩挡住');
    assert.deepEqual(failures,[],'没有浏览器异常或失败请求'); assertions++;
    console.log('通过 '+assertions+' 项检查：游戏分类与归属、蓝绿色色背景、加载转场、导航、公告同步、悬停暂停、计分内容、927/390/320px 布局及减少动态效果。');
  } finally {
    if(client) client.close();
    browser.kill();
    if(browser.pid) spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
  }
}
const timeout=setTimeout(()=>{console.error('浏览器检查超时');process.exitCode=1;},90000);
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>clearTimeout(timeout));
