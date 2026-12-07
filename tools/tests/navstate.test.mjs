import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../../shared/public/site-navigation.js',import.meta.url),'utf8');
const flush=async()=>{for(let n=0;n<12;n++)await Promise.resolve();};
function fixture({site='main',initial={ok:true,running:true}}={}){
  const element=(name='',attributes={})=>{
    const attrs=new Map(Object.entries(attributes)),classes=new Set(),children=[];
    return {textContent:name,children,dataset:{srcSite:attributes['data-src-site']},className:'',
      getAttribute:key=>attrs.get(key)??null,setAttribute:(key,value)=>attrs.set(key,value),removeAttribute:key=>attrs.delete(key),
      classList:{toggle(key,on){if(on)classes.add(key);else classes.delete(key);},contains:key=>classes.has(key)},
      prepend:child=>children.unshift(child),querySelector:selector=>children.find(child=>'.'+child.className===selector)||null};
  };
  const main=element('主站首页',{'data-src-site':'main'}),live=element('Live 赛况',{'data-src-site':'live','title':'查看赛况'}),signup=element('赛事报名',{'data-src-site':'registration'});
  const anchors=[main,live,signup],nav={},documentListeners=new Map(),windowListeners=new Map(),timers=new Map(),calls=[];
  let nextTimer=0,status=initial;
  const document={hidden:false,body:{dataset:{srcSite:site}},querySelector:()=>nav,
    querySelectorAll:selector=>selector.includes('="live"')?[live]:anchors,
    createElement:()=>element(),addEventListener:(name,handler)=>documentListeners.set(name,handler)};
  const window={addEventListener:(name,handler)=>windowListeners.set(name,handler)};
  const fetch=async(route,options)=>{
    calls.push({route,options});
    if(route==='/site-links.json')return {ok:true,json:async()=>({local:{main:'http://127.0.0.1:5173/',live:'http://127.0.0.1:8787/',registration:'http://127.0.0.1:5175/'}})};
    if(typeof status==='function')return status();
    return {ok:true,json:async()=>status};
  };
  vm.runInNewContext(source,{document,window,location:{hostname:'127.0.0.1'},fetch,URL,AbortController,
    setTimeout:(fn,ms)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  return {live,main,signup,calls,document,timers,setStatus:value=>{status=value;},
    event:(name)=>{(documentListeners.get(name)||windowListeners.get(name))?.();},
    runTimer:ms=>{const found=[...timers].find(([,timer])=>timer.ms===ms);if(!found)return false;timers.delete(found[0]);found[1].fn();return true;},
    statusCalls:()=>calls.filter(call=>call.route==='/api/live-status')};
}

test('live state preserves navigation destinations, text and current-page semantics and reuses its orbit layer',async()=>{
  const f=fixture({site:'live'});await flush();
  assert.equal(f.live.href,'http://127.0.0.1:8787/');assert.equal(f.main.href,'http://127.0.0.1:5173/');
  assert.equal(f.live.getAttribute('aria-current'),'page');assert.equal(f.main.getAttribute('aria-current'),null);
  assert.equal(f.live.textContent,'Live 赛况');assert.equal(f.live.getAttribute('aria-label'),'Live 赛况，比赛进行中');
  assert.equal(f.live.getAttribute('title'),'查看赛况，比赛进行中');assert.ok(f.live.classList.contains('is-live-match'));
  assert.equal(f.live.children.length,1);const orbit=f.live.children[0];assert.equal(orbit.getAttribute('aria-hidden'),'true');
  f.event('focus');await flush();assert.equal(f.live.children.length,1);assert.equal(f.live.children[0],orbit);
  f.setStatus({ok:true,running:false});f.event('focus');await flush();
  assert.equal(f.live.classList.contains('is-live-match'),false);assert.equal(f.live.getAttribute('title'),'查看赛况');assert.equal(f.live.getAttribute('aria-label'),null);assert.equal(f.live.getAttribute('aria-current'),'page');
  for(const call of f.statusCalls()){
    assert.equal(call.options.credentials,'omit');assert.equal(call.options.cache,'no-store');assert.equal(call.options.redirect,'error');assert.ok(call.options.signal instanceof AbortSignal);
  }
});

test('hidden documents stop polling and immediately remove activity, then refresh on returning',async()=>{
  const f=fixture();await flush();assert.ok(f.live.classList.contains('is-live-match'));
  assert.equal(f.runTimer(10000),true);await flush();assert.equal(f.statusCalls().length,2);
  f.document.hidden=true;f.event('visibilitychange');await flush();assert.equal(f.live.classList.contains('is-live-match'),false);assert.equal(f.runTimer(10000),false);
  f.event('focus');await flush();assert.equal(f.statusCalls().length,2);
  f.document.hidden=false;f.event('visibilitychange');await flush();assert.equal(f.statusCalls().length,3);assert.ok(f.live.classList.contains('is-live-match'));
});

test('focus and pageshow share one request, and cancelled stale responses cannot relight the navigation',async()=>{
  let resolve;
  const f=fixture({initial:()=>new Promise(done=>{resolve=done;})});
  f.event('focus');f.event('pageshow');await flush();assert.equal(f.statusCalls().length,1);
  f.document.hidden=true;f.event('visibilitychange');await flush();assert.equal(f.statusCalls()[0].options.signal.aborted,true);
  f.setStatus({ok:true,running:false});f.document.hidden=false;f.event('pageshow');await flush();assert.equal(f.statusCalls().length,2);
  resolve({ok:true,json:async()=>({ok:true,running:true})});await flush();assert.equal(f.live.classList.contains('is-live-match'),false);
});

test('malformed data, transport errors and the three-second deadline clear a previous running state',async()=>{
  const f=fixture();await flush();
  for(const value of [null,{},[],{ok:false,running:true},{ok:true,running:'true'},()=>Promise.reject(Error('network')),()=>({ok:false,json:async()=>({ok:true,running:true})})]){
    f.setStatus(value);f.event('focus');await flush();assert.equal(f.live.classList.contains('is-live-match'),false);
    f.setStatus({ok:true,running:true});f.event('focus');await flush();assert.ok(f.live.classList.contains('is-live-match'));
  }
  f.setStatus(()=>new Promise(()=>{}));f.event('focus');await flush();assert.equal(f.runTimer(3000),true);await flush();
  assert.equal(f.live.classList.contains('is-live-match'),false);assert.equal(f.statusCalls().at(-1).options.signal.aborted,true);
});
