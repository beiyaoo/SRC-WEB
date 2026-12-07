import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function createManualResultHttpFixture({multipleGames=false}={}){
  const directory=mkdtempSync(path.join(os.tmpdir(),'src-manual-result-http-'));
  const adminKey='fixture-manual-result-admin-only',apiKey='fixture-manual-result-ingest-only';
  const script=`globalThis.fetch=async()=>{process.stderr.write('UNEXPECTED_MANUAL_RESULT_OUTBOUND\\n');throw Error('No external network in result fixture');};
    const {server,leagues}=await import(${JSON.stringify(new URL('../server/server.js',import.meta.url).href)});
    const {saveManualResult}=await import(${JSON.stringify(new URL('../server/manual-result.js',import.meta.url).href)});
    const {bindSync}=await import(${JSON.stringify(new URL('../server/mc-sync.js',import.meta.url).href)});
    const {TEAMS}=await import(${JSON.stringify(new URL('../public/catalog.js',import.meta.url).href)});
    let store=[...leagues.stores.values()].find(store=>store.event.name==='Result correction fixture');
    if(!store){
      store=leagues.get(leagues.create({name:'Result correction fixture',status:'ended',teamSize:3}).id,true);
      const entries=TEAMS.flatMap((team,index)=>Array.from({length:3},(_,slot)=>({id:'00000000-0000-4000-8000-'+String(index*3+slot+1).padStart(12,'0'),name:'Fixture_'+index+'_'+slot,team:team.name,score:100+index*3+slot,avatar:'black'})));
      store.applyIngest({players:entries});store.event.tournament.phase='setup';bindSync(store,{serverId:'result-fixture-mc',runId:'result-fixture-run'});
      const scores=Object.fromEntries(entries.map(player=>[player.id,player.score]));
      const teamScores=Object.fromEntries(TEAMS.map((team,index)=>[team.name,{rawScore:300+index*9+3,score:300+index*9+3}]));
      const rounds=[{number:1,gameId:'bunny-party',multiplier:1,scores,teamScores,startedAt:100,completedAt:200}];
      if(${multipleGames}) rounds.push({number:2,gameId:'bunny-run',multiplier:2,
        scores:Object.fromEntries(entries.map((player,index)=>[player.id,index%3+5])),
        teamScores:Object.fromEntries(TEAMS.map(team=>[team.name,{rawScore:18,score:36}])),startedAt:210,completedAt:310});
      Object.assign(store.event.tournament,{phase:'playing',rounds});
      Object.assign(store.event.tournament.final,{teams:[TEAMS[0].name,TEAMS[1].name],goals:{[TEAMS[0].name]:2,[TEAMS[1].name]:1}});
      store.event.status='live';store.event.published=true;
      const {resultState}=await import(${JSON.stringify(new URL('../server/manual-result.js',import.meta.url).href)});
      saveManualResult(store,{action:'finish',confirmName:store.event.name,revision:resultState(store).revision,winner:TEAMS[0].name,reason:'Initial isolated result fixture',endReasonType:'system-fault'},undefined,Date.now()-2*3600000);
      leagues.activeId=store.event.id;leagues.saveManifest();
    }
    if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));
    process.send({port:server.address().port,eventId:store.event.id,name:store.event.name,finishedAt:store.event.tournament.final.finishedAt});
    process.on('message',message=>{if(message.stop)process.emit('SIGTERM');});`;
  let child,info,logs='';
  async function start(){
    child=spawn(process.execPath,['--input-type=module','-e',script],{windowsHide:true,stdio:['ignore','pipe','pipe','ipc'],env:{...process.env,
      SRC_HOST:'127.0.0.1',SRC_PORT:'0',SRC_SEED:'empty',SRC_DISABLE_AUTH:'false',SRC_ADMIN_KEY:adminKey,SRC_API_KEY:apiKey,
      SRC_DATA_FILE:path.join(directory,'leaderboard.json'),SRC_ADMIN_CREDENTIALS_FILE:'',SRC_ACCOUNTS_INTERNAL_URL:'',SRC_ACCOUNTS_BRIDGE_KEY:'',
      SRC_MAIN_INTERNAL_URL:'',SRC_MAIN_ORIGIN:'',SRC_REGISTRATION_INTERNAL_URL:'',SRC_SITE_BRIDGE_KEY:'',SRC_LIVE_PUBLIC_ORIGIN:''}});
    child.stdout.on('data',chunk=>logs+=chunk);child.stderr.on('data',chunk=>logs+=chunk);
    info=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Result fixture startup timed out')),10000);
      child.once('message',value=>{clearTimeout(timer);resolve(value);});
      child.once('error',()=>{clearTimeout(timer);reject(Error('Could not start result fixture'));});
      child.once('exit',()=>{clearTimeout(timer);reject(Error('Result fixture exited before startup'));});
    });
  }
  async function stop(){if(child?.exitCode===null&&child?.signalCode===null){const exited=once(child,'exit');child.send({stop:true});await exited;}}
  async function dispose(){await stop();if(path.dirname(path.resolve(directory))!==path.resolve(os.tmpdir())||!path.basename(directory).startsWith('src-manual-result-http-'))throw Error('Unsafe fixture cleanup target');rmSync(directory,{recursive:true,force:true});if(logs.includes('UNEXPECTED_MANUAL_RESULT_OUTBOUND'))throw Error('Unexpected fixture network request');}
  await start();
  return {adminKey,apiKey,directory,get origin(){return 'http://127.0.0.1:'+info.port;},get info(){return info;},stop,async restart(){await stop();await start();},dispose};
}
