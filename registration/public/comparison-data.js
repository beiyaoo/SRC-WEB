import {orderedQuestions} from './question-flow.js';

export function comparisonColumns(questions, snapshots) {
  const columns=[{id:'player',title:'MC 玩家',type:'text'},{id:'result',title:'报名结果',type:'text'},{id:'role',title:'名单身份',type:'text'},{id:'team',title:'队伍',type:'text'}];
  const seen=new Set(['mc_username']);
  function add(q,historical=false){if(seen.has(q.id))return;seen.add(q.id);columns.push({id:'q:'+q.id,questionId:q.id,title:q.title,type:q.type,historical});}
  for(const q of orderedQuestions(questions))if(q.enabled)add(q);
  for(const snapshot of snapshots)for(const q of snapshot)add(q,true);
  return [...columns,{id:'notes',title:'管理备注',type:'textarea'},{id:'createdAt',title:'提交时间（北京时间）',type:'text'},{id:'id',title:'报名编号',type:'text'}];
}
export function comparisonValue(row,column){
  if(column.questionId)return Object.hasOwn(row.answers,column.questionId)?row.answers[column.questionId]:null;
  if(column.id==='result')return row.label||'已提交';
  if(column.id==='role')return {pending:'待分配',member:'参赛成员',substitute:'替补',rejected:'未入选',withdrawn:'已移出'}[row.rosterRole]||'待分配';
  if(column.id==='createdAt')return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(row.createdAt));
  return row[column.id]??null;
}
const empty=v=>v==null||v===''||Array.isArray(v)&&!v.length;
const text=v=>Array.isArray(v)?v.join('；'):String(v);
export function sortComparisonRows(rows,columns,sort='createdAt',direction='desc'){
  const column=columns.find(c=>c.id===sort)||columns.find(c=>c.id==='createdAt');
  const sign=direction==='asc'?1:-1,collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
  return [...rows].sort((a,b)=>{
    const x=comparisonValue(a,column),y=comparisonValue(b,column);
    if(empty(x)!==empty(y))return empty(x)?1:-1;
    const compared=empty(x)?0:column.type==='rating'&&typeof x==='number'&&typeof y==='number'?x-y:collator.compare(text(x),text(y));
    return compared*sign||a.id.localeCompare(b.id);
  });
}
