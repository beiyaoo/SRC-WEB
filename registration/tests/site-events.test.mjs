import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {initializeDatabase} from '../lib/database.mjs';import {createRounds} from '../lib/editions.mjs';import {createOffers} from '../lib/offers.mjs';import {createSiteEvents} from '../lib/site-events.mjs';import {questions,settings} from '../lib/seed.mjs';
test('direct roster feed includes finalized members without offers, excludes reserves and expired members, and works without main linkage',t=>{
 const f=fixture(t),id=f.rounds.current().id;
 assert.equal(f.service.registrationRounds().rounds.find(r=>r.id===id).ready,false);
 f.db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(id);
 for(const [n,role,state,debug]of [[1,'member',null,0],[2,'member','sent',0],[3,'substitute','confirmed',0],[4,'member','expired',0],[5,'member',null,1],[6,'withdrawn','confirmed',0],[7,'member','sent',0]]){
  f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES(?,?,?,?,?,1,'now','now',?,?,?)").run('d'+n,'Player'+n,'uuid'+n,'{}','[]','dreq'+n,id,debug);f.db.prepare('INSERT INTO roster VALUES(?,?,?)').run('d'+n,role,'红色杀手兔');
  if(state)f.db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date,deadline) VALUES(?,?,'invite',?,'红色杀手兔','test@example.com',?,?,0,'SRC','date',?)").run('do'+n,'d'+n,role,'dhash'+n,state,n===7?Date.now()-1000:null);
 }
 const first=f.service.finalizedRoster(id);assert.deepEqual(first.players.map(p=>p.name),['Player1','Player2']);assert.equal(f.service.registrationRounds().rounds.find(r=>r.id===id).players,2);
 assert.ok(first.players.every(p=>!('email'in p)&&!('answers'in p)));assert.equal(f.service.roster('missing').ready,false);
 f.db.prepare("UPDATE roster SET team='蓝色雪地兔' WHERE submission_id='d1'").run();assert.notEqual(f.service.finalizedRoster(id).revision,first.revision);
 f.db.prepare('UPDATE round_rosters SET version=2').run();assert.equal(f.service.finalizedRoster(id).ready,false);
});
function fixture(t, options = {}, linked = false) {
 const db = new DatabaseSync(':memory:');
 t.after(() => db.close());
 initializeDatabase(db);
 db.prepare('INSERT INTO schema_config VALUES(1,1,?)').run(JSON.stringify({questions,settings}));
 const rounds = createRounds(db);
 db.exec('ALTER TABLE submissions ADD COLUMN player_uuid TEXT');
 db.exec("CREATE TABLE players(uuid TEXT PRIMARY KEY,name TEXT NOT NULL,verification TEXT NOT NULL DEFAULT 'email')");
 createOffers(db,rounds,{});
  
 const previousMainUrl = process.env.SRC_MAIN_INTERNAL_URL;
 let service;
 try {
  if (linked) process.env.SRC_MAIN_INTERNAL_URL = 'http://127.0.0.1:1';
  else delete process.env.SRC_MAIN_INTERNAL_URL;
  service = createSiteEvents(db,rounds,{
   fetchSchedule: async () => { throw new Error('Unexpected schedule request'); },
   publishEvent: async () => { throw new Error('Unexpected event publication'); },
   ...options
  });
 } finally {
  if (previousMainUrl === undefined) delete process.env.SRC_MAIN_INTERNAL_URL;
  else process.env.SRC_MAIN_INTERNAL_URL = previousMainUrl;
 }
 return {db,rounds,service,snapshot:{events:[{id:'S9',name:'SRC S9',startsAt:'2027-10-01T12:00Z',opensAt:'2027-09-01T00:00Z',closesAt:'2027-09-28T12:00Z'}]}};
}

test('independent stream roster accepts confirmed substitutes and finalized no-invitation entries without changing the competitive feed',t=>{
 const f=fixture(t);f.service.apply(f.snapshot);const roundId=f.service.view().items.find(row=>row.source_id==='S9').round_id;
 f.db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(roundId);
 const included=[];
 for(const [n,role,state,debug,offerRole] of [[1,'member',null,0],[2,'substitute',null,0],[3,'substitute','confirmed',0],[4,'substitute','sent',0],[5,'substitute','expired',0],[6,'withdrawn','confirmed',0],[7,'substitute',null,1],[8,'substitute','confirmed',0,'member']]){
  const id='00000000-0000-4000-8000-'+String(n).padStart(12,'0');
  f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES(?,?,?,?,?,1,'now','now',?,?,?)").run('stream'+n,'Stream'+n,id,'{}','[]','stream-request'+n,roundId,debug);
  f.db.prepare('INSERT INTO roster VALUES(?,?,?)').run('stream'+n,role,n===2?'':'红队');
  if(state)f.db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES(?,?,'invite',?,'红队','test@example.com',?,?,0,'SRC','date')").run('stream-offer'+n,'stream'+n,offerRole||role,'stream-hash'+n,state);
  if(n<=3)included.push(id);
 }
 const before=f.db.prepare('SELECT * FROM roster ORDER BY submission_id').all();
 const source=f.service.streamRoster({sourceId:'S9'}),direct=f.service.streamRoster({roundId});
 assert.equal(source.ready,true);assert.equal(source.roundId,roundId);assert.equal(source.sourceId,'S9');
 assert.deepEqual(source.players.map(row=>row.id),included);assert.deepEqual(direct.players,source.players);
 assert.deepEqual(source.players.map(row=>row.role),['member','substitute','substitute']);
 assert.ok(source.players.every(row=>!('email'in row)&&!('answers'in row)&&!('token_hash'in row)));
 assert.deepEqual(f.db.prepare('SELECT * FROM roster ORDER BY submission_id').all(),before);
 assert.ok(f.service.finalizedRoster(roundId).players.every(row=>!['Stream2','Stream3'].includes(row.name)),'competitive feed still excludes substitutes');
 f.db.prepare("UPDATE offers SET active=0,state='declined' WHERE submission_id='stream3'").run();
 assert.deepEqual(f.service.streamRoster({roundId}).players.map(row=>row.name),['Stream1','Stream2'],'inactive declined invitation cannot regain eligibility through the no-invitation compatibility path');
 f.db.prepare("UPDATE offers SET state='cancelled' WHERE submission_id='stream3'").run();
 assert.equal(f.service.streamRoster({roundId}).players.some(row=>row.name==='Stream3'),false);
 f.db.prepare("UPDATE offers SET state='expired' WHERE submission_id='stream3'").run();
 assert.equal(f.service.streamRoster({roundId}).players.some(row=>row.name==='Stream3'),false);
 f.db.prepare("UPDATE offers SET state='confirmed',active=1 WHERE submission_id='stream3'").run();
 assert.equal(f.service.streamRoster({roundId}).players.some(row=>row.name==='Stream3'),true,'a newly active confirmed qualification is allowed');
 assert.throws(()=>f.service.streamRoster({sourceId:'S9',roundId}),{status:400});
 f.db.prepare('UPDATE round_rosters SET version=2').run();assert.equal(f.service.streamRoster({sourceId:'S9'}).ready,false);
});

test('linked event counts include real submitted forms before roster confirmation and exclude debug forms', t => {
 const f=fixture(t);f.service.apply(f.snapshot);
 const linked=f.service.view().items.find(item=>item.source_id==='S9');
 assert.equal(linked.registration_count,0);
 for(const [number,status,debug] of [[1,'pending',0],[2,'approved',0],[3,'rejected',0],[4,'pending',1]]){
  f.db.prepare("INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug,status) VALUES(?,?, '{}','[]',1,'now','now',?,?,?,?)").run('count-'+number,'Count_Player'+number,'count-request-'+number,linked.round_id,debug,status);
 }
 const counted=f.service.view().items.find(item=>item.source_id==='S9');
 assert.equal(counted.registration_count,3);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions').get().n,4);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM round_rosters').get().n,0);
 assert.ok(!('answers' in counted)&&!('players' in counted)&&!('email' in counted));
 f.snapshot.events[0].name='SRC S9 renamed';f.service.apply(f.snapshot);
 assert.equal(f.service.view().items.find(item=>item.source_id==='S9').registration_count,3);
});

test('a new event with the same title cannot absorb a cancelled event and its registration records',t=>{
 const f=fixture(t);f.service.apply(f.snapshot);const old=f.service.view().items.find(row=>row.source_id==='S9'),id=old.round_id;
 f.db.prepare("INSERT INTO submissions(id,player,answers,snapshot,revision,created_at,updated_at,request_key,round_id,is_debug) VALUES('saved','Saved_Player','{}','[]',1,'now','now','saved-key',?,0)").run(id);
 f.service.apply({events:[]});assert.equal(f.service.get(id).missing,1);assert.equal(f.rounds.form(id).settings.open,false);
 f.service.apply({events:[{...f.snapshot.events[0],id:'new-S9'}]});
 const replacement=f.service.view().items.find(row=>row.source_id==='new-S9');assert.ok(replacement);assert.notEqual(replacement.round_id,id);assert.equal(f.service.get(id).missing,1);
 assert.equal(f.db.prepare("SELECT round_id FROM submissions WHERE id='saved'").get().round_id,id);assert.equal(f.rounds.list().find(row=>row.id===id).total,1);
});
test('main schedule creates a separate edition and applies renames without revision churn',t=>{const f=fixture(t),old=f.rounds.current().id;f.service.apply(f.snapshot);const id=f.service.view().items[0].round_id,a=f.rounds.form(id);assert.notEqual(id,old);assert.equal(a.settings.events[0].date,'2027-10-01T20:00');assert.equal(a.settings.registrationStart,'2027-09-01T08:00');assert.equal(a.settings.open,true);f.service.apply(f.snapshot);assert.equal(f.rounds.form(id).revision,a.revision);f.snapshot.events[0].name='SRC S9 新名';f.service.apply(f.snapshot);assert.equal(f.rounds.form(id).settings.title,'SRC S9 新名');assert.equal(f.rounds.list().length,2);});

test('saveShared persists standalone edits and rejects stale revisions without publishing', async t => {
 const published = [];
 const f = fixture(t, {publishEvent: async input => published.push(input)});
 const id = f.rounds.current().id, original = f.rounds.form(id);
 const input = structuredClone(original);
 input.settings.title = 'Standalone registration edition';
 input.settings.description = 'Locally edited registration instructions';
 const saved = await f.service.saveShared(id,input);
 assert.equal(f.service.view().enabled,false);
 assert.equal(saved.settings.title,input.settings.title);
 assert.equal(saved.settings.description,input.settings.description);
 assert.equal(saved.revision,original.revision + 1);
 assert.deepEqual(f.rounds.form(id),saved);
 assert.deepEqual(published,[]);

 original.settings.title = 'Stale title must not replace the saved form';
 await assert.rejects(f.service.saveShared(id,original),{status:409});
 assert.deepEqual(f.rounds.form(id),saved);
 assert.deepEqual(published,[]);
});

test('saveShared publishes a linked title patch with its expected snapshot and preserves local fields', async t => {
 const published = [];
 let sourceEvent;
 const f = fixture(t, {publishEvent: async input => {
  published.push(structuredClone(input));
  return {event:{...sourceEvent,...input.event}};
 }}, true);
 sourceEvent = {...f.snapshot.events[0],registrationControl:'schedule'};
 f.service.apply({events:[sourceEvent]});
 const id = f.service.view().items[0].round_id, original = f.rounds.form(id);
 const input = structuredClone(original);
 input.settings.title = 'SRC S9 renamed from registration';
 input.settings.description = 'Instructions remain local to this form';
 input.questions.find(q => q.id === 'contact_email').description = 'Local contact instructions';
 const saved = await f.service.saveShared(id,input);
 assert.equal(f.service.view().enabled,true);
 assert.deepEqual(published,[{
  source:'registration',localId:id,id:sourceEvent.id,
  event:{name:input.settings.title},expected:sourceEvent
 }]);
 assert.equal(saved.settings.title,input.settings.title);
 assert.equal(saved.settings.events[0].name,input.settings.title);
 assert.equal(saved.settings.events[0].date,original.settings.events[0].date);
 assert.equal(saved.settings.description,input.settings.description);
 assert.equal(saved.questions.find(q => q.id === 'contact_email').description,'Local contact instructions');
 assert.equal(saved.revision,original.revision + 1);
 const returnedEvent = {...sourceEvent,name:input.settings.title};
 assert.deepEqual(JSON.parse(f.service.get(id).event_json),returnedEvent);

 await assert.rejects(f.service.saveShared(id,original),{status:409});
 assert.equal(published.length,1,'stale edits must be rejected before publication');
 assert.deepEqual(f.rounds.form(id),saved);
 f.service.apply({events:[returnedEvent]});
 assert.deepEqual(f.rounds.form(id),saved,'the echoed main snapshot must not churn the saved revision');
});
test('removed source closes registration and retains edition; restoring reuses same ID',t=>{const f=fixture(t);f.service.apply(f.snapshot);const id=f.service.view().items[0].round_id;f.service.apply({events:[]});assert.equal(f.rounds.form(id).settings.open,false);assert.equal(f.service.roster('S9').ready,false);f.service.apply(f.snapshot);assert.equal(f.service.view().items[0].round_id,id);assert.equal(f.rounds.form(id).settings.open,true);});
test('only confirmed formal members in finalized roster reach Live',t=>{const f=fixture(t);f.service.apply(f.snapshot);const id=f.service.view().items[0].round_id;assert.equal(f.service.roster('S9').ready,false);f.db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(id);for(const [n,role,state]of [[1,'member','confirmed'],[2,'member','sent'],[3,'substitute','confirmed']]){f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES(?,?,?,?,?,1,'now','now',?,?)").run('s'+n,'Player'+n,'uuid'+n,'{}','[]','req'+n,id);f.db.prepare('INSERT INTO roster VALUES(?,?,?)').run('s'+n,role,'红队');f.db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES(?,?,'invite',?,'红队','test@example.com',?,?,0,'SRC','date')").run('o'+n,'s'+n,role,'hash'+n,state);}assert.deepEqual(f.service.roster('S9').players.map(p=>p.name),['Player1']);f.db.prepare('UPDATE round_rosters SET version=2').run();assert.equal(f.service.roster('S9').ready,false);f.snapshot.events[0].startsAt='2027-10-02T12:00Z';f.service.apply(f.snapshot);assert.equal(f.rounds.form(id).settings.open,false,'issued invitations keep signups closed after a schedule update');});

test('Live receives the latest team after an invited player moves, and excludes revoked membership',t=>{
 const f=fixture(t);f.service.apply(f.snapshot);const id=f.service.view().items[0].round_id;
 const form=f.rounds.form(id);form.settings.open=false;form.settings.registrationControl='closed';f.rounds.save(id,form);
 f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES('moving','Moving_Player','moving-uuid','{}','[]',1,'2027-01-01','2027-01-01','moving-request',?)").run(id);
 f.db.prepare("INSERT INTO roster VALUES('moving','member','红队')").run();
 f.db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES('moving-offer','moving','invite','member','红队','fixture@example.invalid','moving-hash','confirmed',0,'SRC','date')").run();
 const offers=createOffers(f.db,f.rounds,{});
 offers.saveRoster(id,{version:offers.meta(id).version,items:[{id:'moving',role:'member',team:'蓝队'}]});
 assert.equal(f.service.roster('S9').ready,false);
 offers.finalize(id,offers.meta(id).version);
 assert.deepEqual(f.service.roster('S9').players.map(p=>[p.name,p.team]),[['Moving_Player','蓝队']]);
 offers.saveRoster(id,{version:offers.meta(id).version,items:[{id:'moving',role:'substitute',team:''}]});
 offers.finalize(id,offers.meta(id).version);
 assert.deepEqual(f.service.roster('S9').players,[]);assert.deepEqual(f.service.finalizedRoster(id).players,[]);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM submissions').get().n,1);
});

test('upcoming roster feeds follow the verified account UUID name without rewriting submission snapshots', t => {
 const f=fixture(t);f.service.apply(f.snapshot);const id=f.service.view().items[0].round_id;
 const uuid='00000000-0000-4000-8000-000000000001';
 f.db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(id);
 f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES('renamed','OldPlayer',?,?,'[]',1,'now','now','rename-request',?)").run(uuid,JSON.stringify({mc_username:'OldPlayer',unchanged:'answer'}),id);
 f.db.prepare("INSERT INTO roster VALUES('renamed','member','红队')").run();
 f.db.prepare("INSERT INTO offers(id,submission_id,kind,role,team,email,token_hash,state,created_at,event_title,event_date) VALUES('rename-offer','renamed','invite','member','红队','fixture@example.invalid','rename-hash','confirmed',0,'SRC','date')").run();
 f.db.prepare('INSERT INTO players(uuid,name) VALUES(?,?)').run(uuid.replaceAll('-','').toUpperCase(),'NewPlayer');
 const original=f.db.prepare("SELECT * FROM submissions WHERE id='renamed'").get();
 const initial=f.service.roster('S9'),preview=f.service.finalizedRoster(id);
 assert.equal(initial.players[0].id,uuid);assert.equal(initial.players[0].name,'NewPlayer');
 assert.equal(preview.players[0].name,'NewPlayer');assert.equal(preview.players[0].team,'红队');
 assert.ok(initial.players.every(player=>!('account_name'in player)));
 f.db.prepare("UPDATE players SET name='LatestPlayer'").run();
 assert.equal(f.service.roster('S9').players[0].name,'LatestPlayer');
 assert.notEqual(f.service.roster('S9').revision,initial.revision);
 assert.notEqual(f.service.finalizedRoster(id).revision,preview.revision);
 assert.deepEqual(f.db.prepare("SELECT * FROM submissions WHERE id='renamed'").get(),original);

 f.db.prepare("UPDATE players SET verification='name-only'").run();
 assert.equal(f.service.roster('S9').players[0].name,'OldPlayer');
 f.db.prepare('DELETE FROM players').run();
 f.db.prepare("INSERT INTO players(uuid,name) VALUES('unrelated-uuid','OldPlayer')").run();
 assert.equal(f.service.finalizedRoster(id).players[0].name,'OldPlayer','a matching old name cannot replace a different UUID');
});

test('past and archived imports retain submitted names; unscheduled current/new editions may show current account names', t => {
 const f=fixture(t),uuid='00000000-0000-4000-8000-000000000001';
 f.db.prepare('INSERT INTO players(uuid,name) VALUES(?,?)').run(uuid,'NewPlayer');
 const add=(id,key)=>{
  f.db.prepare('INSERT INTO round_rosters(round_id,version,confirmed_version) VALUES(?,1,1)').run(id);
  f.db.prepare("INSERT INTO submissions(id,player,player_uuid,answers,snapshot,revision,created_at,updated_at,request_key,round_id) VALUES(?,'OldPlayer',?,'{}','[]',1,'now','now',?,?)").run(key,uuid,key+'request',id);
  f.db.prepare("INSERT INTO roster VALUES(?,'member','红队')").run(key);
 };
 const current=f.rounds.current().id,currentForm=f.rounds.form(current);currentForm.settings.events=[];currentForm.settings.open=false;currentForm.settings.registrationControl='paused';f.rounds.save(current,currentForm);add(current,'current-name');
 assert.equal(f.service.finalizedRoster(current).players[0].name,'NewPlayer');
 const fresh=f.rounds.create('Unscheduled future');add(fresh,'fresh-name');
 assert.equal(f.service.finalizedRoster(fresh).players[0].name,'NewPlayer');
 f.db.prepare("UPDATE rounds SET opened_at='2020-01-01' WHERE id=?").run(fresh);
 assert.equal(f.service.finalizedRoster(fresh).players[0].name,'OldPlayer','an old unscheduled non-current edition is a snapshot');
 const form=f.rounds.form(fresh);form.settings.events=[{name:'Past match',subtitle:'',date:'2020-01-01T12:00'}];f.rounds.save(fresh,form);
 assert.equal(f.service.finalizedRoster(fresh).players[0].name,'OldPlayer');
 const future=f.rounds.form(fresh);future.settings.events[0].date='2099-01-01T12:00';f.rounds.save(fresh,future);
 assert.equal(f.service.finalizedRoster(fresh).players[0].name,'NewPlayer');
 f.db.prepare("UPDATE rounds SET archived_at='2021-01-01' WHERE id=?").run(fresh);
 assert.equal(f.service.finalizedRoster(fresh).players[0].name,'OldPlayer','explicit archive always wins over a future schedule');
});
