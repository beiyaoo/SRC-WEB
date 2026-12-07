import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {FORMAT,TEAMS} from '../public/catalog.js';
import {newTournament,scoreboard} from '../public/tournament.js';
import Store from '../server/store.js';

const roster=[...TEAMS].reverse().flatMap(team=>['Z','A'].map(prefix=>({id:prefix.toLowerCase()+'-'+team.id,name:prefix+'_'+team.id,team:team.name,score:0})));
const grouped=TEAMS.flatMap(team=>roster.filter(player=>player.team===team.name));
function game(players=roster,teamScores={}){
  return {number:1,gameId:'food-rush',multiplier:1,scores:Object.fromEntries(players.map(player=>[player.id,50])),teamScores:Object.fromEntries(TEAMS.map(team=>[team.name,{rawScore:teamScores[team.id]??100,score:teamScores[team.id]??100}]))};
}
function fixture(t){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'src-team-order-')),file=path.join(directory,'board.json');
  const store=new Store({dataFile:file,seed:'empty'});store.load();store.event.format=FORMAT;store.event.tournament=newTournament();
  t.after(()=>{clearTimeout(store._saveTimer);fs.rmSync(directory,{recursive:true,force:true});});
  return {store,file};
}
test('before play and during game preparation, teams follow the eight-team order and equal-score players retain roster order within each team',()=>{
  const tournament=newTournament();
  for(const gameId of [null,'food-rush']){
    if(gameId)tournament.upcomingGame={number:1,gameId};
    const board=scoreboard(tournament,roster,gameId);
    assert.deepEqual(board.teams.map(team=>team.name),TEAMS.map(team=>team.name));
    assert.deepEqual(board.players.map(player=>player.id),grouped.map(player=>player.id));
    assert.ok(board.players.every(player=>player.rank===1&&player.displayedScore===0));
  }
});
test('scores remain primary; equal personal scores follow their teams actual leaderboard positions',()=>{
  const tournament=newTournament();tournament.rounds=[game(roster,{blue:500,green:400,red:300,orange:200,yellow:200})];
  tournament.rounds[0].scores['a-red']=100;
  const board=scoreboard(tournament,roster);
  assert.deepEqual(board.teams.slice(0,5).map(team=>team.name),[TEAMS[5],TEAMS[3],TEAMS[0],TEAMS[1],TEAMS[2]].map(team=>team.name));
  assert.equal(board.players[0].id,'a-red');assert.equal(board.players[0].rank,1);
  assert.deepEqual(board.players.slice(1,5).map(player=>player.id),['z-blue','a-blue','z-green','a-green']);
  assert.ok(board.players.slice(1).every(player=>player.rank===2));
});
test('a game scoreboard uses that games team positions while totals use the complete event positions',()=>{
  const tournament=newTournament();tournament.rounds=[game(roster,{blue:500,red:100})];
  tournament.rounds.push({...game(),number:2,gameId:'parkour-temple',teamScores:Object.fromEntries(TEAMS.map(team=>[team.name,{rawScore:team.id==='red'?1000:0,score:team.id==='red'?1000:0}]))});
  assert.equal(scoreboard(tournament,roster,'food-rush').teams[0].name,TEAMS[5].name);
  assert.equal(scoreboard(tournament,roster,'food-rush').players[0].team,TEAMS[5].name);
  assert.equal(scoreboard(tournament,roster).teams[0].name,TEAMS[0].name);
  assert.equal(scoreboard(tournament,roster).players[0].team,TEAMS[0].name);
});
test('confirmed tiebreak order takes precedence over the default team order for equal team scores',()=>{
  const tournament=newTournament();tournament.phase='qualification';tournament.rounds=[game()];tournament.qualifiedOrder=[...TEAMS].reverse().map(team=>team.name);
  const board=scoreboard(tournament,roster);assert.deepEqual(board.teams.map(team=>team.name),tournament.qualifiedOrder);
  assert.deepEqual(board.players.map(player=>player.id),roster.map(player=>player.id));
});
test('archived standings retain imported scores and order tied players by their teams',()=>{
  const tournament=newTournament();tournament.phase='archived';tournament.archivedTeamScores=Object.fromEntries(TEAMS.map(team=>[team.name,team.id==='purple'?500:100]));
  const board=scoreboard(tournament,roster.map(player=>({...player,score:10})));
  assert.equal(board.teams[0].name,TEAMS[6].name);assert.deepEqual(board.players.slice(0,2).map(player=>player.id),['z-purple','a-purple']);assert.ok(board.players.every(player=>player.score===10&&player.rank===1));
});
test('API snapshots, SSE ranks and persisted roster order use the same default order',t=>{
  const {store,file}=fixture(t);let patch;store.on('update',value=>{patch=value;});store.applyIngest({replace:true,players:roster});
  const expected=grouped.map(player=>player.id),snapshot=store.snapshot({limit:100});
  assert.deepEqual(snapshot.players.map(player=>player.id),expected);assert.deepEqual(snapshot.teamScores.map(team=>team.name),TEAMS.map(team=>team.name));
  assert.deepEqual(snapshot.teams,TEAMS.map(team=>team.name));assert.deepEqual(patch.ranks.map(([id])=>id),expected);
  assert.equal(store.snapshot({sort:'name',limit:100}).players[0].name,'A_blue');
  store.saveNow();const restored=new Store({dataFile:file,seed:'empty'});restored.load();assert.deepEqual(restored.snapshot({limit:100}).players.map(player=>player.id),expected);
});
test('API rank ordering follows team positions when personal scores are tied after scoring',t=>{
  const {store}=fixture(t);store.event.tournament.rounds=[game(roster,{yellow:800,red:700})];store.applyIngest({replace:true,players:roster});
  const snapshot=store.snapshot({limit:100}),board=scoreboard(store.event.tournament,[...store.players.values()]);
  assert.deepEqual(snapshot.players.map(player=>player.id),board.players.map(player=>player.id));assert.deepEqual(snapshot.players.slice(0,2).map(player=>player.id),['z-yellow','a-yellow']);assert.ok(snapshot.players.every(player=>player.rank===1&&player.score===50));
});
