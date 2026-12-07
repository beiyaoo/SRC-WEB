import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {passwordHash} from '../lib/passwords.mjs';

export async function startRosterInsightsFixture(){
  const folder=mkdtempSync(path.join(os.tmpdir(),'src-roster-insights-'));
  const password='Isolated-Roster-Checks-123';
  const bridgeKey=randomUUID();let available=true;const historyRequests=[];
  const averages={Alice_Test:1000,Bob_Test:200,Carol_Test:900,Dave_Test:300};
  const live=http.createServer((req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.headers['x-src-site-bridge']!==bridgeKey){res.writeHead(403);return res.end('{}');}
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname!=='/api/internal/site-roster-history'){res.writeHead(404);return res.end('{}');}
    if(!available){res.writeHead(503);return res.end(JSON.stringify({error:'Isolated Live fixture unavailable'}));}
    const candidates=JSON.parse(url.searchParams.get('players'));
    historyRequests.push(candidates);
    const bySubmissionId={};
    for(const player of candidates){const average=averages[player.name]??null;bySubmissionId[player.key]={average,eventCount:average===null?0:1,gameCount:average===null?0:8,totalScore:average,partialEventCount:0,events:average===null?[]:[{id:'past-score-fixture',name:'历史计分样本',score:average,games:8,source:'round-scores',match:'uuid'}],match:average===null?'none':'uuid'};}
    res.end(JSON.stringify({available:true,metric:'average-event-personal-total',unit:'分/届',description:'已结束完整赛事个人原始总分均值',teamSize:3,linkedEventId:'fixture-current-live',bySubmissionId}));
  });
  await new Promise(resolve=>live.listen(0,'127.0.0.1',resolve));
  const liveOrigin='http://127.0.0.1:'+live.address().port;
  const child=spawn(process.execPath,['server.mjs'],{cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,DATA_DIR:folder,HOST:'127.0.0.1',PORT:'0',COOKIE_SECURE:'false',ADMIN_PASSWORD:password,SRC_ADMIN_CREDENTIALS_FILE:'',SRC_ACCOUNTS_BRIDGE_KEY:'',SRC_ACCOUNTS_INTERNAL_URL:'',SRC_MAIN_INTERNAL_URL:'',SRC_LIVE_INTERNAL_URL:liveOrigin,SRC_SITE_BRIDGE_KEY:bridgeKey,SRC_PLAYER_COOKIE_DOMAIN:''}});
  let db;
  async function close(){
    db?.close();db=null;
    if(child.exitCode===null){child.kill();await once(child,'exit');}
    live.closeAllConnections();await new Promise(resolve=>live.close(resolve));
    if(path.dirname(path.resolve(folder))!==path.resolve(os.tmpdir())||!path.basename(folder).startsWith('src-roster-insights-'))throw Error('Unsafe fixture cleanup path');
    rmSync(folder,{recursive:true,force:true});
  }
  try{
    const origin=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Isolated registration startup timed out')),10000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('Isolated registration exited'));});
      child.stdout.on('data',chunk=>{const match=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);if(match){clearTimeout(timer);resolve(match[0]);}});
      child.stderr.resume();
    });
    db=new DatabaseSync(path.join(folder,'registration.sqlite'));db.exec('PRAGMA foreign_keys=ON');
    const round=db.prepare('SELECT * FROM rounds LIMIT 1').get(),form=JSON.parse(round.form_data),now=new Date().toISOString();
    form.settings={...form.settings,title:'分队参考隔离测试',open:false,registrationControl:'closed',debugMode:false,events:[{name:'分队参考隔离测试',date:new Date(Date.now()+86400000).toISOString().slice(0,16)}]};
    db.prepare('UPDATE rounds SET title=?,form_data=? WHERE id=?').run(form.settings.title,JSON.stringify(form),round.id);
    const hash=await passwordHash(password),items=[];
    for(const [index,name] of Object.keys(averages).entries()){
      const uuid=randomUUID(),id='fixture-'+index;
      db.prepare("INSERT INTO players(uuid,name,verification,created_at,updated_at,email,password_hash) VALUES(?,?,'email',1,1,?,?)").run(uuid,name,name.toLowerCase()+'@example.com',hash);
      const answers={mc_username:name,contact_email:name.toLowerCase()+'@example.com',team_preference:index<2?'是，并且组不上我就不来了':'否，我没有想要组队的队友',teammates:index===0?'bob_test':index===1?'ALICE_TEST':'',pvp:index===0?0:6,parkour:7,strategy:8};
      db.prepare('INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,player_uuid) VALUES(?,?,?,?,1,?,?,?,?,?)').run(id,name,JSON.stringify(answers),JSON.stringify(form.questions),now,now,randomUUID(),round.id,uuid);
      const team=index%2?'蓝队':'红队';db.prepare("INSERT INTO roster(submission_id,role,team) VALUES(?,'member',?)").run(id,team);
      items.push({id,player:name,uuid,role:'member',team});
    }
    db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version,teams_json) VALUES(?,0,-1,?)').run(round.id,JSON.stringify(['红队','蓝队']));
    async function request(route,{method='GET',data,cookie,headers={}}={}){
      const response=await fetch(origin+route,{method,headers:{...(data?{'Content-Type':'application/json',Origin:origin}:{}),...(cookie?{Cookie:cookie}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})});
      const json=await response.json();return {response,json};
    }
    return {origin,password,roundId:round.id,items,db,historyRequests,request,setHistoryAvailable:value=>{available=value;},close};
  }catch(error){await close();throw error;}
}
