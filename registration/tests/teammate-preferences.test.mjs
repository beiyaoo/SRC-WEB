import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {buildTeammatePreferences, createTeammatePreferences, requestedMinecraftNames, TEAM_PREFERENCE_TITLE, STRICT_TEAM_CHOICE} from '../lib/teammate-preferences.mjs';

const uuid = digit => digit.repeat(32);
const question = (id, title, type, extra={}) => ({id, title, type, section:'preferences', enabled:true, options:[], ...extra});
const form = () => [
  question('team_preference', TEAM_PREFERENCE_TITLE, 'radio', {options:[STRICT_TEAM_CHOICE,'是，但是组不上也没关系','否，我没有想要组队的队友']}),
  question('teammates','你意向的队友们是？','textarea',{showWhen:{questionId:'team_preference',operator:'notEquals',value:'否，我没有想要组队的队友'}}),
  question('message','我想对管理组说的','textarea')
];
const row = (id, player, requests, extra={}) => ({id, player, round_id:'current', player_uuid:null, is_debug:0,
  snapshot:JSON.stringify(form()), answers:JSON.stringify({team_preference:STRICT_TEAM_CHOICE,teammates:requests}), ...extra});
const view = (submissions, extra={}) => buildTeammatePreferences({roundId:'current', submissions, ...extra});

test('only reciprocal strict preferences create deterministic groups and exact relationship edges',()=>{
  const rows=[row('a','Player_A','@PLAYER_B; Player_C / player_b'),row('b','Player_B','Player_A'),row('c','Player_C','Player_A')];
  const result=view(rows);
  assert.equal(result.items.length,3);
  assert.equal(result.items[0].strictChoice,true);
  assert.equal(result.items[0].choice,STRICT_TEAM_CHOICE);
  assert.deepEqual(result.items[0].requestedNames,['PLAYER_B','Player_C']);
  assert.deepEqual(result.items[0].mutualWith.map(x=>x.submissionId),['b','c']);
  assert.deepEqual(result.relationships.map(x=>[x.a,x.b]),[['a','b'],['a','c']]);
  assert.deepEqual(result.mutualGroups[0].submissionIds,['a','b','c']);
  assert.equal(result.mutualGroups[0].id,view(rows.toReversed()).mutualGroups[0].id);
});

test('connected reciprocal requests stay together without inventing a third pair',()=>{
  const result=view([row('a','Player_A','Player_B'),row('b','Player_B','Player_A\nPlayer_C'),row('c','Player_C','Player_B')]);
  assert.equal(result.mutualGroups.length,1);
  assert.deepEqual(result.mutualGroups[0].submissionIds,['a','b','c']);
  assert.deepEqual(result.relationships.map(x=>[x.a,x.b]),[['a','b'],['b','c']]);
});

test('one-way, flexible, unrecognized answers and identity substrings never become mandatory groups',()=>{
  const cases=[
    [row('a','Player_A','Player_B'),row('b','Player_B','')],
    [row('a','Player_A','Player_B'),row('b','Player_B','Player_A',{answers:JSON.stringify({team_preference:'是，但是组不上也没关系',teammates:'Player_A'})})],
    [row('a','Player_A','Player_B'),row('b','Player_B','Player_A',{answers:JSON.stringify({team_preference:STRICT_TEAM_CHOICE+' forged',teammates:'Player_A'})})],
    [row('a','Player_A','Player_B_suffix'),row('b','Player_B','Player_A')],
    [row('a','Player_A','SuperPlayer_B'),row('b','Player_B','Player_A')],
  ];
  for(const rows of cases)assert.deepEqual(view(rows).mutualGroups,[]);
});

test('teammate parsing handles delimiters but ignores long IDs, contact URLs and negative clauses',()=>{
  assert.deepEqual(requestedMinecraftNames('Player_A\n@player_b，Player_C;Player_D/PLAYER_A、（Player_E）;ABCDEFGHIJKLMNOPQ;bad@example.com;https://example.com/Player_X;不要和Player_Z'),['Player_A','player_b','Player_C','Player_D','Player_E']);
  assert.deepEqual(requestedMinecraftNames({forged:'Player_A'}),[]);
  assert.deepEqual(requestedMinecraftNames('éPlayer_B Player_B\u200DSuffix 想和Player_C组队'),['Player_BSuffix','Player_C']);
  const rows=[row('a','Player_A','不要和Player_B'),row('b','Player_B','Player_A')];
  assert.deepEqual(view(rows).mutualGroups,[]);
  const ambiguous=[row('a','Player_A','不要和Player_C，Player_B'),row('b','Player_B','Player_A')];
  assert.deepEqual(view(ambiguous).mutualGroups,[]);
  assert.match(view(ambiguous).items[0].requestWarning,/核对/);
});

test('unrelated answers and negative teammate questions are never treated as desired players',()=>{
  const a=row('a','Player_A','',{answers:JSON.stringify({team_preference:STRICT_TEAM_CHOICE,message:'希望和 Player_B 组队',enemy:'Player_B'})});
  const questions=[...form(),question('enemy','不想和哪些队友组队？','textarea')];
  a.snapshot=JSON.stringify(questions);
  const b=row('b','Player_B','Player_A');
  assert.deepEqual(view([a,b]).items[0].requestedNames,[]);
  assert.deepEqual(view([a,b]).mutualGroups,[]);
  a.snapshot=JSON.stringify([...form(),question('opinion','你认为最好的队友是谁？','textarea')]);
  a.answers=JSON.stringify({team_preference:STRICT_TEAM_CHOICE,opinion:'Player_B'});
  assert.deepEqual(view([a,b]).mutualGroups,[]);
});

test('hidden, skipped and disabled preference fields cannot revive stale answers',()=>{
  const hidden=form();hidden[1].showWhen={questionId:'team_preference',operator:'equals',value:'否，我没有想要组队的队友'};
  const disabled=form();disabled[0].enabled=false;
  const jumped=form();jumped[0].jumps=[{value:STRICT_TEAM_CHOICE,targetId:'agreement'}];jumped.push(question('agreement','确认','text',{section:'confirm'}));
  for(const questions of [hidden,disabled,jumped]){
    const a=row('a','Player_A','Player_B',{snapshot:JSON.stringify(questions)});
    assert.deepEqual(view([a,row('b','Player_B','Player_A')]).mutualGroups,[]);
  }
});

test('snapshot semantics survive later form changes; corrupt snapshots do not fall back to a new form',()=>{
  const current=form();current[0].options=['否'];
  const rows=[row('a','Player_A','Player_B'),row('b','Player_B','Player_A')];
  assert.equal(view(rows,{questions:current}).mutualGroups.length,1);
  for(const snapshot of ['broken', '[]', '{}', null])assert.deepEqual(view([{...rows[0],snapshot},rows[1]],{questions:form()}).mutualGroups,[]);
});

test('recognized conditional custom questions and a single strict checkbox choice are supported',()=>{
  const questions=[question('custom_choice','组队意愿及平衡调整','checkbox',{options:[STRICT_TEAM_CHOICE,'可接受调整']}),question('custom_ids','请填写对方 MC ID','text',{showWhen:{questionId:'custom_choice',operator:'equals',value:STRICT_TEAM_CHOICE}})];
  const rows=['A','B'].map((suffix,i)=>row(suffix,'Player_'+suffix,'',{snapshot:JSON.stringify(questions),answers:JSON.stringify({custom_choice:[STRICT_TEAM_CHOICE],custom_ids:'Player_'+(i?'A':'B')})}));
  assert.equal(view(rows).mutualGroups.length,1);
  rows[0].answers=JSON.stringify({custom_choice:[STRICT_TEAM_CHOICE,'可接受调整'],custom_ids:'Player_B'});
  assert.equal(view(rows).items[0].strictChoice,false);
  assert.deepEqual(view(rows).mutualGroups,[]);
});

test('other editions and debug submissions cannot satisfy a current request',()=>{
  const rows=[row('a','Player_A','Player_B'),row('b','Player_B','Player_A',{round_id:'previous'}),row('debug','Player_B','Player_A',{is_debug:1})];
  const result=view(rows);
  assert.deepEqual(result.items.map(x=>x.submissionId),['a']);
  assert.deepEqual(result.items[0].unresolvedNames,['Player_B']);
  assert.deepEqual(result.mutualGroups,[]);
});

test('stable UUID bindings match old MC IDs after renaming without using arbitrary questionnaire names',()=>{
  const rows=[row('a','New_A','OLD_B',{player_uuid:uuid('1')}),row('b','New_B','old_a',{player_uuid:uuid('2')})];
  const identities=[{name:'Old_A',uuid:uuid('1')},{name:'Old_B',uuid:uuid('2')},{name:'New_A',uuid:uuid('1'),current:true},{name:'New_B',uuid:uuid('2'),current:true}];
  assert.equal(view(rows,{identities}).mutualGroups.length,1);
  rows[0].answers=JSON.stringify({team_preference:STRICT_TEAM_CHOICE,teammates:'Old_B',mc_username:'Forged_A'});
  rows[1].answers=JSON.stringify({team_preference:STRICT_TEAM_CHOICE,teammates:'Forged_A'});
  assert.deepEqual(view(rows,{identities}).mutualGroups,[]);
});

test('legacy unbound records still match unique exact current MC IDs without acquiring UUID aliases',()=>{
  const rows=[row('a','Player_A','Player_B'),row('b','Player_B','Player_A')];
  const identities=[{name:'Player_A',uuid:uuid('1'),current:true},{name:'Player_B',uuid:uuid('2'),current:true},{name:'Old_A',uuid:uuid('1')}];
  assert.equal(view(rows,{identities}).mutualGroups.length,1);
  rows[1].answers=JSON.stringify({team_preference:STRICT_TEAM_CHOICE,teammates:'Old_A'});
  assert.deepEqual(view(rows,{identities}).mutualGroups,[]);
});

test('a recycled name resolves to its current verified UUID owner and conflicting aliases stay unresolved',()=>{
  const rows=[row('a','New_A','Player_B',{player_uuid:uuid('1')}),row('b','Player_B','Old_A',{player_uuid:uuid('2')})];
  const historical={name:'Old_A',uuid:uuid('1')};
  const identities=[historical,{name:'Old_A',uuid:uuid('3'),current:true}];
  assert.deepEqual(view(rows,{identities}).mutualGroups,[]);
  const c=row('c','Old_A','Player_B',{player_uuid:uuid('3')});
  assert.deepEqual(view([...rows,c],{identities}).mutualGroups[0].submissionIds,['b','c']);
  assert.deepEqual(view(rows,{identities:[historical,{name:'Old_A',uuid:uuid('3')}]}).mutualGroups,[]);
});

test('duplicate names, duplicate UUID submissions and self-selection never create false pairs',()=>{
  assert.deepEqual(view([row('a','Player_A','Player_A')]).relationships,[]);
  assert.deepEqual(view([row('a','Player_A','Player_B'),row('b1','Player_B','Player_A'),row('b2','PLAYER_B','Player_A')]).relationships,[]);
  assert.deepEqual(view([row('a','Player_A','Player_B',{player_uuid:uuid('1')}),row('b','Player_B','Player_A',{player_uuid:uuid('1')})]).relationships,[]);
});

test('database view is scoped, read-only, uses trusted aliases and excludes private fields',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec('CREATE TABLE submissions(id TEXT PRIMARY KEY,round_id TEXT,player TEXT,player_uuid TEXT,is_debug INTEGER,answers TEXT,snapshot TEXT);CREATE TABLE players(uuid TEXT,name TEXT,verification TEXT);');
    const insert=db.prepare('INSERT INTO submissions VALUES(?,?,?,?,?,?,?)');
    const add=r=>insert.run(r.id,r.round_id,r.player,r.player_uuid,r.is_debug,r.answers,r.snapshot);
    add(row('a','New_A','Old_B',{player_uuid:uuid('1'),answers:JSON.stringify({team_preference:STRICT_TEAM_CHOICE,teammates:'Old_B',contact_email:'private@example.com',message:'secret note'})}));
    add(row('b','New_B','Old_A',{player_uuid:uuid('2')}));
    add(row('old_a','Old_A','',{round_id:'previous',player_uuid:uuid('1')}));
    add(row('old_b','Old_B','',{round_id:'previous',player_uuid:uuid('2')}));
    db.prepare('INSERT INTO players VALUES(?,?,?)').run(uuid('1'),'New_A','email');
    db.prepare('INSERT INTO players VALUES(?,?,?)').run(uuid('2'),'New_B','email');
    const before=db.prepare('SELECT total_changes() n').get().n;
    const service=createTeammatePreferences(db,{get:id=>{assert.equal(id,'current');return{id};}});
    const result=service.view('current');
    assert.deepEqual(result.mutualGroups[0].submissionIds,['a','b']);
    assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
    assert.equal(JSON.stringify(result).includes('private@example.com'),false);
    assert.equal(JSON.stringify(result).includes('secret note'),false);
    assert.equal(result.items.length,2);
  }finally{db.close();}
});
