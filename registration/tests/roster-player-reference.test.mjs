import test from 'node:test';
import assert from 'node:assert/strict';
import {renderPlayerInsights,renderPlayerSelfRatings} from '../public/roster-insights.js';

const player={id:'new-player',player:'New_Player'};
const reference=(ratings,historyAvailable=true)=>({
  history:{available:historyAvailable,bySubmissionId:historyAvailable?{'new-player':{average:null,eventCount:0}}:{}},
  selfRatings:{bySubmissionId:{'new-player':ratings}}
});

test('new players show their actual three questionnaire ratings including zero without inventing history',()=>{
  const html=renderPlayerInsights(player,reference({pvp:0,parkour:7,strategy:8}));
  assert.match(html,/data-new-player/);
  assert.match(html,/新玩家/);
  assert.match(html,/data-self-rating="pvp"[^>]*>PVP <b>0\/10<\/b>/);
  assert.match(html,/data-self-rating="parkour"[^>]*>跑酷 <b>7\/10<\/b>/);
  assert.match(html,/data-self-rating="strategy"[^>]*>协作 <b>8\/10<\/b>/);
  assert.doesNotMatch(html,/估算|1,500|1500|0 分\/届/);
});

test('missing, out-of-range and untrusted self ratings remain unfilled rather than zero or markup',()=>{
  const invalid=[undefined,null,-1,11,3.5,NaN,Infinity,false,'0','7','0"><script>window.bad=1</script>',{value:5},[]];
  for(const value of invalid){
    const html=renderPlayerSelfRatings(player,reference({pvp:value,parkour:value,strategy:value}));
    assert.equal((html.match(/未填写/g)||[]).length,3);
    assert.doesNotMatch(html,/<b>0\/10<\/b>|<script|window\.bad|&lt;script/i);
  }
  const missing=renderPlayerSelfRatings(player,{history:{available:true,bySubmissionId:{}}});
  assert.equal((missing.match(/未填写/g)||[]).length,3);
});

test('unavailable history never labels a player new while their saved questionnaire ratings remain readable',()=>{
  const html=renderPlayerInsights(player,reference({pvp:0,parkour:7,strategy:8},false));
  assert.match(html,/历史暂不可用/);
  assert.doesNotMatch(html,/data-new-player|新玩家|估算|0 分\/届/);
  for(const score of [0,7,8])assert.ok(html.includes(`<b>${score}/10</b>`));
});
