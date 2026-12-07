import {resolveQuestions} from '../public/question-flow.js';

const fields=['pvp','parkour','strategy'];
const empty=()=>({pvp:null,parkour:null,strategy:null});
function decoded(value){
  if(typeof value!=='string')return value;
  try{return JSON.parse(value);}catch{return null;}
}
function ratingsFor(row){
  const result=empty(),questions=decoded(row.snapshot),answers=decoded(row.answers);
  // Only the applicant's saved questionnaire can authorize an answer. A newer
  // form must not resurrect fields omitted or skipped in an older submission.
  if(!Array.isArray(questions)||!answers||typeof answers!=='object'||Array.isArray(answers))return result;
  let active;
  try{active=resolveQuestions(questions,answers).questions;}catch{return result;}
  for(const key of fields){
    const matching=questions.filter(question=>question?.id===key);
    const question=matching.length===1?matching[0]:null;
    const value=Object.hasOwn(answers,key)?answers[key]:null;
    if(question?.type==='rating'&&question.enabled===true&&active.includes(question)&&Number.isInteger(value)&&value>=0&&value<=10)result[key]=value;
  }
  return result;
}

/** Read-only, private projection; never infer a score or expose other answers. */
export function buildRosterSelfRatings({roundId,submissions=[]}={}){
  if(typeof roundId!=='string'||!roundId)throw new TypeError('A registration round ID is required');
  const bySubmissionId={};
  for(const row of submissions){
    if(!row||row.round_id!==roundId||row.is_debug||typeof row.id!=='string'||!row.id)continue;
    Object.defineProperty(bySubmissionId,row.id,{value:ratingsFor(row),enumerable:true,configurable:true});
  }
  return {bySubmissionId};
}

export function createRosterSelfRatings(db,rounds){
  function view(roundId){
    rounds.get(roundId);
    const submissions=db.prepare('SELECT id,round_id,is_debug,answers,snapshot FROM submissions WHERE round_id=? AND is_debug=0 ORDER BY id').all(roundId);
    return buildRosterSelfRatings({roundId,submissions});
  }
  return {view};
}
