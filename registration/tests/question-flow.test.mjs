import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveQuestions,orderedQuestions} from '../public/question-flow.js';
import {validateAnswers,validateSchema} from '../lib/validation.mjs';
import {settings} from '../lib/seed.mjs';
const q=(id,type='text',extra={})=>({id,title:id,type,section:'basic',required:true,enabled:true,options:type==='radio'||type==='checkbox'?['是','否']:[],...extra});
const base=()=>[q('mc_username'),q('contact_email'),q('choice','radio'),q('detail','text',{showWhen:{questionId:'choice',operator:'equals',value:'是'}}),q('end','text')];
const answers={mc_username:'Test_Player',contact_email:'123456@qq.com',choice:'否',end:'done'};
const schema=questions=>({settings,questions});
const ids=(questions,a)=>resolveQuestions(questions,a).questions.map(q=>q.id);
test('hidden required questions are omitted and stale or forged answers are not stored',()=>{
  const qs=base();validateSchema(schema(qs));const clean=validateAnswers(qs,{...answers,detail:{forged:'hidden'}});assert.equal(clean.detail,undefined);assert.equal(clean.end,'done');assert.deepEqual(ids(qs,answers),['mc_username','contact_email','choice','end']);assert.throws(()=>validateAnswers(qs,{...answers,choice:'是'}),{status:400});assert.equal(validateAnswers(qs,{...answers,choice:'是',detail:'队友名字'}).detail,'队友名字');
});
test('negative conditions wait for an answered active source; hidden sources never activate later branches',()=>{
  const qs=base();qs[3]=q('detail','radio',{showWhen:{questionId:'choice',operator:'equals',value:'是'}});qs.splice(4,0,q('nested','text',{showWhen:{questionId:'detail',operator:'notEquals',value:'是'}}));
  assert.ok(!ids(qs,{...answers,detail:'否'}).includes('nested'));assert.ok(!ids(qs,{...answers,choice:'是'}).includes('nested'));assert.ok(ids(qs,{...answers,choice:'是',detail:'否'}).includes('nested'));
});
test('forward jumps skip required questions, their stale answers and empty sections',()=>{
  const qs=base();qs[2].jumps=[{value:'否',targetId:'end'}];qs[3].section='preferences';qs[4].section='confirm';validateSchema(schema(qs));assert.deepEqual(ids(qs,answers),['mc_username','contact_email','choice','end']);assert.equal(validateAnswers(qs,{...answers,detail:'stale'}).detail,undefined);assert.deepEqual([...new Set(resolveQuestions(qs,answers).questions.map(q=>q.section))],['basic','confirm']);
});
test('checkbox multiple matches use configured priority and invalid source answers do not bypass validation',()=>{
  const qs=base();qs[2].type='checkbox';qs[2].jumps=[{value:'是',targetId:'end'},{value:'否',targetId:'detail'}];assert.deepEqual(ids(qs,{...answers,choice:['否','是']}),['mc_username','contact_email','choice','end']);assert.throws(()=>validateAnswers(qs,{...answers,choice:['是','forged']}),{status:400});assert.throws(()=>validateAnswers(qs,{...answers,choice:['是','是']}),{status:400});
});
test('rating conditions preserve zero and end-of-form jump does not require skipped fields',()=>{
  const qs=base();qs[2].type='rating';qs[2].jumps=[{value:0,targetId:'__submit__'}];qs[3].showWhen={questionId:'choice',operator:'equals',value:1};validateSchema(schema(qs));const clean=validateAnswers(qs,{...answers,choice:0});assert.equal(clean.choice,0);assert.equal(clean.end,undefined);assert.throws(()=>validateAnswers(qs,{...answers,choice:'0'}),{status:400});
});
test('logic follows the same section order used by the form, even when editor array is mixed',()=>{
  const qs=base();qs[3].section='preferences';const mixed=[qs[3],qs[0],qs[1],qs[2],qs[4]];assert.deepEqual(orderedQuestions(mixed).map(q=>q.id),['mc_username','contact_email','choice','end','detail']);assert.doesNotThrow(()=>validateSchema(schema(mixed)));
});
test('schema rejects missing, disabled, future or non-choice condition sources and invalid options',()=>{
  for(const change of [qs=>qs[3].showWhen.questionId='missing',qs=>qs[3].showWhen.questionId='end',qs=>qs[3].showWhen.questionId='mc_username',qs=>qs[2].enabled=false,qs=>qs[3].showWhen.value='deleted option',qs=>qs[3].showWhen.operator='unsupported']){const qs=base();change(qs);assert.throws(()=>validateSchema(schema(qs)),{status:400});}
});
test('schema blocks backwards/circular jumps, missing targets, duplicate triggers and invalid choice values',()=>{
  for(const jumps of [[{value:'是',targetId:'choice'}],[{value:'是',targetId:'mc_username'}],[{value:'是',targetId:'missing'}],[{value:'是',targetId:'end'},{value:'是',targetId:'__submit__'}],[{value:'missing',targetId:'end'}]]){const qs=base();qs[2].jumps=jumps;assert.throws(()=>validateSchema(schema(qs)),{status:400});}
});
test('identity and QQ contact cannot be hidden or skipped through jumps',()=>{
  let qs=base();qs[1].showWhen={questionId:'choice',operator:'equals',value:'是'};assert.throws(()=>validateSchema(schema(qs)),{status:400});qs=base();const choice=qs.splice(2,1)[0];qs.unshift(choice);choice.jumps=[{value:'否',targetId:'end'}];assert.throws(()=>validateSchema(schema(qs)),{status:400});choice.jumps=[{value:'否',targetId:'mc_username'}];assert.doesNotThrow(()=>validateSchema(schema(qs)));
});
test('changing an upstream answer discards dependent answers before subsequent conditions are evaluated',()=>{
  const qs=base();const first=resolveQuestions(qs,{...answers,choice:'是',detail:'old'});const second=resolveQuestions(qs,{...first.answers,choice:'否'});assert.equal(second.answers.detail,undefined);const third=resolveQuestions(qs,{...second.answers,choice:'是'});assert.equal(third.answers.detail,undefined);assert.ok(ids(qs,third.answers).includes('detail'));
});
