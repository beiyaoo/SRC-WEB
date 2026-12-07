'use strict';

 
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {connect, waitForDevtools} = require('./screenshot');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'src-homepage-links-'));
  const configFile = path.join(state, 'config/site.json');
  fs.mkdirSync(path.dirname(configFile));
  fs.mkdirSync(path.join(state, 'data'));
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/site.json'), 'utf8').replace(/^\uFEFF/, ''));
  delete fixture.links.github;
  delete fixture.links.resourcePack;
  fixture.content.live={...fixture.content.live,url:'',disabled:true};
  fs.writeFileSync(configFile, JSON.stringify(fixture));
  fs.writeFileSync(path.join(state, 'config/admin.json'), JSON.stringify({password:'isolated-link-test',secret:'isolated-link-test-only-secret'}));
  fs.writeFileSync(path.join(state, 'data/registrations.json'), '[]');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('SRC_')));
  const port=5600+Math.floor(Math.random()*500);
  const server = spawn(process.execPath, [path.join(__dirname, '../server.js')], {
    env: {...env, PORT:String(port), HOST:'127.0.0.1', SRC_STATE_DIR:state, COOKIE_SECURE:'false'}, stdio:['ignore','pipe','pipe'], windowsHide:true,
  });
  let output = '', browser, client, cookie = '', checks = 0;
  server.stdout.on('data', chunk => { output += chunk; });
  server.stderr.on('data', chunk => { output += chunk; });
  const check = (value, label) => { assert.ok(value, label); checks++; };
  try {
    for (let i=0; i<80 && !/http:\/\/127\.0\.0\.1:\d+/.test(output); i++) {
      if (server.exitCode !== null) throw Error('Isolated server exited before listening');
      await delay(100);
    }
    const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    assert.ok(match && Number(match[1]), 'Isolated server provides its port');
    const base = 'http://127.0.0.1:' + match[1];
    async function api(route, method='GET', body) {
      const response = await fetch(base+route, {method,headers:{'Content-Type':'application/json',Cookie:cookie},body:body===undefined?undefined:JSON.stringify(body)});
      if (route==='/api/admin/login' && response.ok) cookie=response.headers.get('set-cookie').split(';')[0];
      return {status:response.status, body:await response.json()};
    }
    check((await api('/api/admin/login','POST',{password:'isolated-link-test'})).status===200, 'Isolated admin login');
    let overview=(await api('/api/admin/overview')).body;
    const defaults=await api('/api/admin/config','PUT',{config:overview.config,revision:overview.revision});
    check(defaults.status===200, 'Legacy config remains saveable: '+(defaults.body.message||defaults.status));
    assert.deepEqual(defaults.body.config.links.github,{label:'GitHub',url:''});checks++;
    assert.deepEqual(defaults.body.config.links.resourcePack,{label:'资源包公示',url:''});checks++;
    overview=(await api('/api/admin/overview')).body;
    const baseline=structuredClone(overview.config);
    const unchanged=fs.readFileSync(configFile,'utf8');
    for (const key of ['github','resourcePack']) {
      for (const url of ['javascript:alert(1)','data:text/html,test','//example.com','/local','https:example.com','https:///example.com','https://user:pass@example.com','https://example.com/\nnext','https://example.com/\\next','https://','https://example.com/'+'x'.repeat(500),123]) {
        const config=structuredClone(baseline);config.links[key].url=url;
        check((await api('/api/admin/config','PUT',{config,revision:overview.revision})).status===400, key+' rejects unsafe/malformed URL');
        assert.equal(fs.readFileSync(configFile,'utf8'),unchanged);checks++;
      }
    }
    const cdpPort=9900+Math.floor(Math.random()*100);
    browser=spawn(process.env.EDGE_PATH||'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', ['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+path.join(state,'edge'),'about:blank'], {stdio:'ignore',windowsHide:true});
    await waitForDevtools(cdpPort);
    const target=await (await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`,{method:'PUT'})).json();
    client=await connect(target.webSocketDebuggerUrl);
    await client.send('Page.enable');await client.send('Runtime.enable');await client.send('Network.enable');
    const cookieAt=cookie.indexOf('=');
    await client.send('Network.setCookie',{name:cookie.slice(0,cookieAt),value:cookie.slice(cookieAt+1),url:base});
    const errors=[];client.on(message=>{if(message.method==='Runtime.exceptionThrown')errors.push(message.params.exceptionDetails.text);});
    const evaluate=async expression=>{
      const result=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function until(expression) {
      for(let i=0;i<100;i++){if(await evaluate(expression))return;await delay(80);}
      throw Error('Timed out: '+expression);
    }
    async function input(field,value) {
      await evaluate(`(()=>{const n=document.querySelector('[data-path="${field}"]');n.value=${JSON.stringify(value)};n.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    }
    await client.send('Page.navigate',{url:base+'/admin/#site'});
    await until('document.querySelectorAll("[data-external-url]").length === 2');
    check(await evaluate('[...document.querySelectorAll("[data-external-url]")].every(n=>n.closest("fieldset").querySelector("legend").textContent==="入口链接")'), 'New fields render under 入口链接');
    check(await evaluate('document.querySelector(\'[data-path="links.github.label"]\').value==="GitHub" && document.querySelector(\'[data-path="links.resourcePack.label"]\').value==="资源包公示"'), 'Default button labels render');
    await input('links.github.url','javascript:alert(1)');
    await evaluate('document.getElementById("btn-save").click()');
    check(await evaluate('!document.querySelector(\'[data-path="links.github.url"]\').checkValidity()'), 'Admin rejects unsafe URL before saving');
    assert.equal(fs.readFileSync(configFile,'utf8'),unchanged);checks++;
    await input('links.github.label','项目源代码');await input('links.github.url','https://github.com/example/project?tab=readme#readme');
    await input('links.resourcePack.label','资源包下载说明');await input('links.resourcePack.url','http://example.com/resource-pack');
    await evaluate('document.getElementById("btn-save").click()');
    await until('document.getElementById("dirty").textContent.startsWith("已保存")');
    const saved=(await api('/api/admin/overview')).body.config;
    const expected=structuredClone(baseline);
    expected.links.github={label:'项目源代码',url:'https://github.com/example/project?tab=readme#readme'};
    expected.links.resourcePack={label:'资源包下载说明',url:'http://example.com/resource-pack'};
    assert.deepEqual(saved,expected,'Admin saves both links without changing other config');checks++;
    assert.deepEqual((await api('/api/site')).body.links,saved.links,'Public API preserves the saved links');checks++;
    assert.deepEqual(JSON.parse(fs.readFileSync(configFile,'utf8')),expected,'Saved links persist on disk');checks++;
    assert.deepEqual(errors,[],'Admin browser has no runtime exceptions');checks++;
    console.log(`Passed ${checks} homepage link checks; all writes used temporary SRC_STATE_DIR.`);
  } finally {
    if(client)client.close();
    if(browser){browser.kill();if(browser.pid)spawn('taskkill',['/PID',String(browser.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});}
    server.kill();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
