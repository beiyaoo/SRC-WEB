import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createQqBot, rosterMentions, selectPublicationTeams} from '../lib/qq-bot.mjs';
import {HttpError} from '../lib/validation.mjs';

const member=(id,name)=>({id,name});
function fixture({images}={}) {
  const db=new DatabaseSync(':memory:'), calls=[], members=new Map(), players=new Map();
  const config={appId:'app',adminGroupId:'management',targetGroupId:'competition',roundId:'round-one',adminOpenids:new Set(['manager'])};
  const notice={id:'round-one',title:'SRC 报名测试赛',officialUrl:'https://signup.example.test/apply?round=round-one',open:true,revision:'1'};
  let admin=true, fail='', count=0, onUpload=()=>{}, onImage=()=>{};
  const view={eventId:'event-one',revision:'revision-one',teams:['red','orange','yellow','green','cyan','blue','purple','pink'].map((id,index)=>({id,name:id,size:3,expectedSize:3,ready:true,published:false,players:[member('uuid-'+index,'Player_'+index),member('other-'+index,'Other_'+index),member('third-'+index,'Third_'+index)]}))};
  const api={async sendText(groupId,text,options){calls.push({type:'text',groupId,text,options});},async uploadImage(groupId,bytes){calls.push({type:'upload',groupId,bytes});if(fail==='upload')throw new HttpError(502,'图片上传失败');await onUpload();return bytes.toString();},async sendImage(groupId,fileInfo,options){calls.push({type:'image',groupId,fileInfo,options});if(fail==='image')throw new HttpError(502,'图片发送失败');await onImage(fileInfo);},async sendMarkdown(groupId,text,options){calls.push({type:'markdown',groupId,text,options});if(fail==='markdown')throw new HttpError(502,'提醒发送失败');}};
  const bindings={lookup:(id,group)=>members.get(group+':'+id),playerForOpenid:(openid,group)=>openid==='manager'&&group==='management'?{uuid:'admin-player',name:'Admin'}:null,consume(code,{openid,groupId}){players.set(groupId+':'+openid,code);return{playerUuid:'bound-player',playerName:'Bound_Player'};}};
  const publication={async read(round){assert.equal(round,'round-one');return structuredClone(view);},async publish(round,input){calls.push({type:'publish',round,input});if(input.revision!==view.revision)throw new HttpError(409,'名单已改变');for(const team of view.teams)if(input.teamIds.includes(team.id))team.published=true;view.revision='revision-'+(++count);return structuredClone(view);}};
  const create=()=>createQqBot({db,config,api,bindings,publication,registration:async()=>({...notice}),images,isAdmin:()=>admin,render:({teams})=>Buffer.from(teams.map(team=>team.id).join(','))});
  let bot=create();
  const event=(content,{group='management',openid='manager',id='message-'+(++count),eventId=id}={})=>({op:0,t:'GROUP_AT_MESSAGE_CREATE',id:eventId,d:{id,group_openid:group,author:{member_openid:openid},content}});
  async function send(content,options){const payload=typeof content==='string'?event(content,options):content;bot.enqueue(payload);await bot.drain();return payload;}
  return{db,calls,view,config,members,players,send,event,get bot(){return bot;},async restart(){await bot.stop();bot=create();},setAdmin:value=>{admin=value;},setFail:value=>{fail=value;},setUploadHook:fn=>{onUpload=fn;},setImageHook:fn=>{onImage=fn;}};
}

test('manual publication sends only chosen ready teams, an image and Markdown mentions to the competition group',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.members.set('competition:uuid-0','bound-openid');
  await f.send('/公布分队 红队');
  assert.deepEqual(f.calls.map(call=>call.type),['upload','publish','image','markdown','text']);
  const image=f.calls.find(call=>call.type==='image'),mentions=f.calls.find(call=>call.type==='markdown');
  assert.equal(image.groupId,'competition');assert.equal(image.options,undefined);assert.equal(mentions.options,undefined);
  assert.match(mentions.text,/<qqbot-at-user id="bound-openid" \/>/);assert.match(mentions.text,/@Other\\_0/);
  assert.doesNotMatch(mentions.text,/Player_1/);assert.deepEqual(f.calls.find(call=>call.type==='publish').input.teamIds,['red']);
  assert.equal(f.calls.at(-1).groupId,'management');assert.ok(f.calls.at(-1).options.msgId);
});

test('management group, member allowlist and current website administrator binding are all required',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  await f.send('/公布分队 1',{group:'competition'});
  await f.send('/公布分队 1',{openid:'outsider'});
  f.setAdmin(false);await f.send('/公布分队 1');
  assert.equal(f.calls.filter(call=>call.type==='publish'||call.type==='image').length,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bot_jobs').get().n,0);
});

test('duplicate platform message IDs cannot publish again even across restart or different event envelope IDs',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  const event=await f.send('/公布分队 1');
  await f.restart();await f.send({...event,id:'different-event-envelope'});
  assert.equal(f.calls.filter(call=>call.type==='image').length,1);
  assert.equal(f.view.teams.filter(team=>team.published).length,1);
});

test('a failed mention send remains pending, blocks the next batch and retries only the unfinished step',async t=>{
  const f=fixture();t.after(()=>f.db.close());f.setFail('markdown');await f.send('/公布分队 1');
  const job=f.db.prepare('SELECT * FROM qq_bot_jobs').get();assert.equal(job.image_sent,1);assert.equal(job.mentions_sent,0);
  await f.send('/公布分队 1');assert.equal(f.calls.filter(call=>call.type==='image').length,1);
  await f.restart();f.setFail('');await f.send('/重发分队 '+job.id);
  assert.equal(f.calls.filter(call=>call.type==='image').length,1);assert.equal(f.calls.filter(call=>call.type==='publish').length,1);
  assert.equal(f.db.prepare('SELECT phase FROM qq_bot_jobs').get().phase,'complete');
});

test('upload failure cannot publish a website roster; a changed pending roster cannot be sent',async t=>{
  const f=fixture();t.after(()=>f.db.close());f.setFail('upload');await f.send('/公布分队 1');
  const job=f.db.prepare('SELECT * FROM qq_bot_jobs').get();assert.equal(f.view.teams[0].published,false);
  f.setFail('');f.view.teams[0].players[0].name='Changed_Player';await f.send('/重发分队 '+job.id);
  assert.equal(f.calls.filter(call=>call.type==='image'||call.type==='publish').length,0);
  await f.send('/取消发布 '+job.id);assert.equal(f.db.prepare('SELECT phase FROM qq_bot_jobs').get().phase,'cancelled');
});

test('binding works in competition group and callback persistence contains neither binding codes nor full messages',async t=>{
  const f=fixture();t.after(()=>f.db.close());await f.send('/绑定+ABCD234567',{group:'competition',openid:'player-openid'});
  assert.equal(f.players.get('competition:player-openid'),'ABCD234567');
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM qq_bot_events').all()),/ABCD234567|player-openid|绑定/);
  await f.send('/绑定+ABCD234567',{group:'unconfigured',openid:'other-player'});assert.equal(f.players.has('unconfigured:other-player'),false);
});

test('roster changes while uploading and event relinking after restart cannot release a stale poster',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  f.setUploadHook(()=>{f.view.teams[0].players[0].name='Changed_Player';});
  await f.send('/公布分队 1');
  assert.equal(f.calls.filter(call=>['image','markdown','publish'].includes(call.type)).length,0);
  const job=f.db.prepare('SELECT * FROM qq_bot_jobs').get();
  f.setUploadHook(()=>{});f.view.teams[0].players[0].name='Player_0';f.view.eventId='different-event';
  await f.restart();await f.send('/重发分队 '+job.id);
  assert.equal(f.calls.filter(call=>['image','markdown','publish'].includes(call.type)).length,0);
});

test('selection enforces batch sizes and readiness, and fallback player text cannot forge mentions',()=>{
  const f=fixture();try{
    assert.equal(selectPublicationTeams(f.view,'4').length,4);
    assert.throws(()=>selectPublicationTeams(f.view,'红队 蓝队'),{status:409});
    f.view.teams[0].ready=false;assert.throws(()=>selectPublicationTeams(f.view,'红队'),{status:409});
    const text=rosterMentions([{id:'red',players:[{name:'<qqbot-at-user id="victim" />'}]}],{lookup:()=>null},'competition');
    assert.equal(text.includes('victim'),false);assert.match(text,/@Player/);
  }finally{f.db.close();}
});

test('registration reminder confirmation rechecks website administrator access and delivers once across restarts',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  await f.send('/报名提醒');
  assert.equal(f.calls.some(call=>call.groupId==='competition'),false);
  const id=f.calls.at(-1).text.match(/[A-F0-9]{10}/)?.[0];assert.ok(id);
  f.setAdmin(false);await f.send('/确认报名提醒 '+id+' 否');
  assert.equal(f.calls.some(call=>call.groupId==='competition'),false);
  f.setAdmin(true);await f.send('/确认报名提醒 '+id+' 否');
  const sends=()=>f.calls.filter(call=>call.groupId==='competition');
  assert.equal(sends().length,1);assert.equal(sends()[0].options,undefined);
  assert.doesNotMatch(sends()[0].text,/<qqbot-at-everyone/);
  assert.match(sends()[0].text,/现已开启报名/);
  await f.restart();await f.send('/确认报名提醒 '+id+' 是');assert.equal(sends().length,1);
});

test('registration reminder drafts cannot be created by unauthorized members or from the competition group',async t=>{
  const f=fixture();t.after(()=>f.db.close());
  await f.send('/报名提醒',{openid:'untrusted'});
  await f.send('/报名提醒',{group:'competition'});
  assert.equal(f.calls.some(call=>call.groupId==='competition'&&call.type==='markdown'),false);
  assert.equal(f.calls.some(call=>/确认报名提醒 [A-F0-9]{10}/.test(call.text||'')),false);
});

test('four saved workshop team images resume after partial failure without repeating acknowledged images',async t=>{
  const images={prepare:async({teams})=>teams.map(team=>({key:team.id,bytes:Buffer.from('saved-'+team.id)}))};
  const f=fixture({images});t.after(()=>f.db.close());
  f.setImageHook(file=>{if(file==='saved-yellow')throw new HttpError(502,'模拟第三张失败');});
  await f.send('/公布分队 4');
  const job=f.db.prepare('SELECT * FROM qq_bot_jobs').get();
  assert.deepEqual(JSON.parse(job.image_progress),['red','orange']);assert.equal(job.image_sent,0);
  assert.equal(f.calls.filter(call=>call.type==='markdown').length,0);
  await f.restart();f.setImageHook(()=>{});await f.send('/重发分队 '+job.id);
  const sent=f.calls.filter(call=>call.type==='image').map(call=>call.fileInfo);
  assert.deepEqual(sent,['saved-red','saved-orange','saved-yellow','saved-yellow','saved-green']);
  assert.equal(f.calls.filter(call=>call.type==='publish').length,1);
  assert.equal(f.calls.filter(call=>call.type==='markdown').length,1);
  assert.equal(f.db.prepare('SELECT phase FROM qq_bot_jobs').get().phase,'complete');
});

test('missing workshop images never publish and artwork changes cannot silently replace a pending image plan',async t=>{
  let mode='missing';
  const images={prepare:async({teams})=>{if(mode==='missing')throw new HttpError(404,'请先在工坊保存');return teams.map(team=>({key:team.id,bytes:Buffer.from(mode+'-'+team.id)}));}};
  const f=fixture({images});t.after(()=>f.db.close());
  await f.send('/公布分队 4');assert.equal(f.db.prepare('SELECT COUNT(*) n FROM qq_bot_jobs').get().n,0);
  assert.equal(f.calls.filter(call=>call.type==='publish').length,0);
  mode='saved';f.setImageHook(file=>{if(file==='saved-yellow')throw new HttpError(502,'模拟第三张失败');});
  await f.send('/公布分队 4');const job=f.db.prepare('SELECT * FROM qq_bot_jobs').get();
  const before=f.calls.filter(call=>call.type==='image').length;
  mode='changed';await f.send('/重发分队 '+job.id);
  assert.equal(f.calls.filter(call=>call.type==='image').length,before);
  assert.match(f.calls.at(-1).text,/成图已改变/);
});

test('overview re-send requires all teams published and sends the saved overview without changing website publication',async t=>{
  let preparations=0;
  const images={prepare:async({teams})=>{preparations++;assert.equal(teams.length,8);return[{key:'overview',bytes:Buffer.from('saved-overview')}];}};
  const f=fixture({images});t.after(()=>f.db.close());
  await f.send('/发送总览');assert.equal(preparations,0);
  f.view.teams.forEach(team=>{team.published=true;});
  await f.send('/发送总览');
  assert.equal(preparations,1);assert.equal(f.calls.filter(call=>call.type==='publish').length,0);
  assert.deepEqual(f.calls.filter(call=>call.type==='image').map(call=>call.fileInfo),['saved-overview']);
});
