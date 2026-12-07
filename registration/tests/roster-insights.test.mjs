import test from 'node:test';
import assert from 'node:assert/strict';
import {renderPlayerInsights,renderTeamInsights} from '../public/roster-insights.js';
test('admin reference escapes player-supplied teammate text and questionnaire labels',()=>{
  const data={history:{available:true,bySubmissionId:{a:{average:0,eventCount:2,partialEventCount:1}}},preferences:{questionTitle:'"/><script>question</script>',items:[{submissionId:'a',strictChoice:true,choice:'" onclick="alert(1)',requestedNames:['<img src=x onerror=alert(1)>'],mutualWith:[{player:'<script>peer</script>'}],requestWarning:'<b>人工核对</b>'}]}};
  const html=renderPlayerInsights({id:'a'},data);assert.ok(!html.includes('<script>'));assert.ok(!html.includes('<img'));assert.match(html,/&lt;script&gt;peer/);assert.match(html,/0 分\/届（2 届）/);assert.match(html,/未计入 1 届（不完整或待核对）/);assert.match(html,/&lt;b&gt;人工核对/);
});
test('unknown scores are never displayed as zero or silently counted as known',()=>{
  const data={history:{available:true,bySubmissionId:{a:{average:null,eventCount:0},b:{average:0,eventCount:1}}}};
  assert.match(renderPlayerInsights({id:'a'},data),/新玩家/);
  const html=renderTeamInsights([{id:'a'},{id:'b'},{id:'debug',isDebug:true}],data);assert.match(html,/已知 1\/2 人，新玩家 1 人/);assert.match(html,/合计：0/);
});
