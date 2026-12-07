import {test} from 'node:test';
import assert from 'node:assert/strict';
import {editableSubRoundGames, analyzeSubRoundGrid} from '../public/sub-round-editor.js';

const names = ['红色杀手兔', '橙色烈焰兔', '黄色闪电兔', '绿色原谅兔', '青队', '蓝队', '紫队', '粉队'];
const round = (count = 4) => ({gameId: 'bunny-party', number: 1, completedAt: 1800000000000,
  teamScores: Object.fromEntries(names.slice(0,count).map((name,index) => [name,{rawScore:index*30,score:index*60}]))});
const detail = (rounds, extra = {}) => ({event: {id:'fixture',tournament:{phase:'finished',rounds,...extra}}});

test('the editor accepts every completed game with authoritative team scores, including MC, manual-result and archived events', () => {
  for (const phase of ['playing','finished','archived']) {
    const data = detail([round()], {phase,manualResult:{winner:names[0]}});data.event.mcSync={serverId:'fixture'};
    const games = editableSubRoundGames(data);
    assert.equal(games.length,1);assert.deepEqual(games[0].teams.map(team=>team.name),names.slice(0,4));
    assert.deepEqual(games[0].teams.map(team=>team.score),[0,60,120,180], 'full scores already include the game multiplier');
  }
  assert.equal(editableSubRoundGames(detail([{...round(),completedAt:null,complete:true}])).length,1);
  assert.equal(editableSubRoundGames(detail([round(8)]))[0].teams.length,8);
});

test('missing rounds, incomplete games, hidden scores and incomplete authoritative team totals never expose an entry', () => {
  assert.deepEqual(editableSubRoundGames(null),[]);
  assert.deepEqual(editableSubRoundGames(detail([])),[]);
  for(const candidate of [{...round(),completedAt:null},{...round(),scoresHidden:true},{...round(),teamScores:{}},
    {...round(),teamScores:{'红队':{rawScore:2}}},{...round(),teamScores:{'红队':{score:-1}}}]) {
    assert.deepEqual(editableSubRoundGames(detail([candidate])),[]);
  }
  assert.deepEqual(editableSubRoundGames(detail([{...round(),gameId:'cave-quest',completedAt:null,complete:false}])),[]);
});

test('grid entries are increments, retain explicit zero, use exact authoritative team names and sum to the full game score', () => {
  const game = editableSubRoundGames(detail([round()]))[0];
  const check = analyzeSubRoundGrid(game,[['0','20','50','100'],['0','40','70','80']]);
  assert.equal(check.matches,true);assert.deepEqual(check.errors,[]);assert.deepEqual(check.totals,[0,60,120,180]);
  assert.deepEqual(check.subRounds,[
    {number:1,teamScores:Object.fromEntries(names.slice(0,4).map((name,index)=>[name,[0,20,50,100][index]]))},
    {number:2,teamScores:Object.fromEntries(names.slice(0,4).map((name,index)=>[name,[0,40,70,80][index]]))},
  ]);
});

test('blanks are never silently counted as zero, and negative, fractional, exponential or unsafe scores cannot be saved', () => {
  const game = editableSubRoundGames(detail([round()]))[0];
  for(const value of ['', ' ', '-1', '1.5', '1e2', 'Infinity', '9007199254740992']) {
    const check=analyzeSubRoundGrid(game,[[value,'60','120','180']]);
    assert.equal(check.matches,false);assert.ok(check.errors.length>0);
  }
  const mismatch=analyzeSubRoundGrid(game,[['0','60','120','179']]);
  assert.deepEqual(mismatch.errors,[]);assert.equal(mismatch.matches,false);
});

test('one to thirty-two rows and every team column are required, with safe cumulative totals', () => {
  const game=editableSubRoundGames(detail([round()]))[0];
  assert.equal(analyzeSubRoundGrid(game,[]).matches,false);
  assert.equal(analyzeSubRoundGrid(game,Array.from({length:33},()=>['0','0','0','0'])).matches,false);
  assert.ok(analyzeSubRoundGrid(game,[['0','60']]).errors.length);
  const rows=Array.from({length:32},(_,index)=>index?['0','0','0','0']:['0','60','120','180']);
  assert.equal(analyzeSubRoundGrid(game,rows).matches,true);
  assert.ok(analyzeSubRoundGrid(game,[['9007199254740991','0','0','0'],['1','0','0','0']]).errors.length);
});

test('eight-team saved sub-rounds remain numeric records and unusual exact team names do not alter object prototypes', () => {
  const source=round(8);source.subRounds=[{number:1,teamScores:Object.fromEntries(names.map((name,index)=>[name,index*60]))}];
  const game=editableSubRoundGames(detail([source]))[0];assert.deepEqual(game.subRounds,source.subRounds);
  assert.equal(analyzeSubRoundGrid(game,[names.map((_,index)=>String(index*60))]).matches,true);
  const special={teams:[{name:'__proto__',score:0},{name:'constructor',score:1}]};
  const check=analyzeSubRoundGrid(special,[['0','1']]);assert.equal(check.matches,true);
  assert.equal(Object.hasOwn(check.subRounds[0].teamScores,'__proto__'),true);assert.equal(check.subRounds[0].teamScores.__proto__,0);
});
