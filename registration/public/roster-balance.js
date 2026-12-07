const idOrder=(a,b)=>String(a.id).localeCompare(String(b.id),'en');
const fixed=row=>row.role==='member'&&!!row.offer;
const finite=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
export function rosterFingerprint(items,teams){
  return JSON.stringify({teams,items:items.map(row=>({id:row.id,role:row.role,team:row.team||'',fixed:fixed(row)})).sort(idOrder)});
}
export function assignmentConflicts(items,groups=[]){
  const byId=new Map(items.map(row=>[row.id,row]));
  return groups.map(group=>{
    const rows=group.submissionIds.map(id=>byId.get(id)).filter(Boolean);
    if(rows.length<2)return null;
    const teams=new Set(rows.filter(row=>row.role==='member'&&row.team).map(row=>row.team));
    const unassigned=rows.filter(row=>row.role!=='member'||!row.team);
    return teams.size>1||unassigned.length?{id:group.id,players:rows.map(row=>row.player),message:teams.size>1?'互选必组玩家目前分属不同队伍':'互选必组玩家尚未全部安排到同一队伍'}:null;
  }).filter(Boolean);
}
function objective(bins){
  const counts=bins.map(bin=>bin.count),newPlayers=bins.map(bin=>bin.newPlayerCount),totals=bins.map(bin=>bin.score);
  return [Math.max(...counts)-Math.min(...counts),Math.max(...newPlayers)-Math.min(...newPlayers),Math.max(...totals)-Math.min(...totals),totals.reduce((sum,value)=>sum+value*value,0)];
}
const better=(a,b)=>a.some((value,i)=>a.slice(0,i).every((x,j)=>Math.abs(x-b[j])<1e-8)&&value<b[i]-1e-8);
function prepare(input){
  const {items,teams,scores={},groups=[],teamSize,includePending=false}=input,errors=[];
  if(!Array.isArray(items)||!Array.isArray(teams)||!teams.length||teams.length>32)return {errors:['请先保留 1 至 32 支队伍。']};
  if(!Number.isInteger(teamSize)||teamSize<1||teamSize>64)errors.push('请填写每队 1 至 64 人的明确容量。');
  if(teams.some(team=>typeof team!=='string'||!team.trim())||new Set(teams.map(team=>String(team).trim().toLowerCase())).size!==teams.length)errors.push('队伍名称不能为空，也不能出现重复或仅大小写不同的名称。');
  if(new Set(items.map(row=>row.id)).size!==items.length)errors.push('当前名单有重复记录，请先刷新。');
  const candidates=items.filter(row=>!row.isDebug&&(row.role==='member'||includePending&&row.role==='pending'));
  if(!candidates.length)errors.push('当前范围内没有可分队玩家；可先手动设为参赛成员，或勾选纳入待分配玩家。');
  if(candidates.length>teams.length*teamSize)errors.push(`范围内 ${candidates.length} 位玩家，超过 ${teams.length} 队 × ${teamSize} 人的总容量。`);
  const byId=new Map(items.map(row=>[row.id,row])),eligible=new Set(candidates.map(row=>row.id));
  const parent=new Map(candidates.map(row=>[row.id,row.id]));
  const find=id=>{let key=id;while(parent.get(key)!==key)key=parent.get(key);return key;};
  for(const group of groups){
    const ids=[...new Set(group.submissionIds||[])];if(!ids.some(id=>eligible.has(id)))continue;
    const excluded=ids.filter(id=>!eligible.has(id));
    if(excluded.length){errors.push(`必须同队组 ${ids.map(id=>byId.get(id)?.player||'未知玩家').join('、')} 未全部纳入本次范围；请先处理待分配/替补等身份，不能拆散互选组。`);continue;}
    for(const id of ids.slice(1))parent.set(find(id),find(ids[0]));
  }
  const units=new Map();
  for(const row of candidates){const key=find(row.id);if(!units.has(key))units.set(key,{id:key,rows:[],score:0,pinned:null});units.get(key).rows.push(row);}
  const known=candidates.map(row=>scores[row.id]).filter(finite);
  for(const unit of units.values()){
    unit.rows.sort(idOrder);unit.size=unit.rows.length;
    const values=unit.rows.map(row=>scores[row.id]).filter(finite);
    unit.score=values.reduce((sum,value)=>sum+value,0);unit.newPlayerCount=unit.size-values.length;
    const pins=[...new Set(unit.rows.filter(fixed).map(row=>row.team))];
    if(pins.some(team=>!teams.includes(team)))errors.push(`已邀请玩家 ${unit.rows.filter(fixed).map(row=>row.player).join('、')} 的当前队伍无效，请先刷新或手动处理。`);
    if(pins.length>1)errors.push(`互选必组玩家 ${unit.rows.map(row=>row.player).join('、')} 已有邀请且分属不同队伍，建议不会自动移动已邀请成员。`);
    unit.pinned=pins[0]||null;
    if(unit.size>teamSize)errors.push(`互选必组 ${unit.rows.map(row=>row.player).join('、')} 共 ${unit.size} 人，超过每队 ${teamSize} 人容量。`);
  }
  return {errors,candidates,units:[...units.values()],scores,hasHistory:known.length>0,newPlayerCount:candidates.length-known.length};
}
export function suggestBalancedRoster(input){
  const prepared=prepare(input);if(prepared.errors.length)return {ok:false,errors:prepared.errors};
  const {teams,teamSize,includePending=false,items}=input,{units,scores,hasHistory,newPlayerCount}=prepared;
  const bins=teams.map(name=>({name,units:[],count:0,newPlayerCount:0,score:0})),at=new Map(bins.map(bin=>[bin.name,bin]));
  const change=(unit,bin,direction)=>{bin.count+=direction*unit.size;bin.newPlayerCount+=direction*unit.newPlayerCount;bin.score+=direction*unit.score;};
  const place=(unit,bin)=>{bin.units.push(unit);change(unit,bin,1);};
  const choicesFor=unit=>bins.filter(bin=>bin.count+unit.size<=teamSize).map(bin=>{change(unit,bin,1);const value=objective(bins);change(unit,bin,-1);return {bin,value};}).sort((a,b)=>better(a.value,b.value)?-1:better(b.value,a.value)?1:teams.indexOf(a.bin.name)-teams.indexOf(b.bin.name));
  for(const unit of units.filter(unit=>unit.pinned).sort(idOrder)){const bin=at.get(unit.pinned);if(bin.count+unit.size>teamSize)return {ok:false,errors:[`${bin.name} 的已邀请成员及必须同队伙伴超过每队 ${teamSize} 人，建议不能自动解除固定安排。`]};place(unit,bin);}
  const loose=units.filter(unit=>!unit.pinned).sort((a,b)=>b.size-a.size||b.newPlayerCount-a.newPlayerCount||b.score-a.score||idOrder(a,b));
  function fill(index){
    if(index===loose.length)return true;
    const unit=loose[index],choices=choicesFor(unit);
    for(const {bin} of choices){place(unit,bin);if(fill(index+1))return true;bin.units.pop();change(unit,bin,-1);if(++steps>30000)return false;}
    return false;
  }
  let steps=0;
  // Large rosters use bounded greedy placement rather than deep recursive calls.
  let placed=true;
  if(loose.length>100){for(const unit of loose){const choices=choicesFor(unit);if(!choices.length){placed=false;break;}place(unit,choices[0].bin);}}
  else placed=fill(0);
  if(!placed)return {ok:false,errors:['当前容量、固定成员与互选组限制下未找到可用建议；请调整每队容量、队伍数量或先手动分配，系统不会拆组。']};
  // Swap whole movable groups; never move invited players or split a mutual group.
  let improvements=0;
  for(let pass=0;pass<8;pass++){
    let changed=false;const movable=bins.flatMap(bin=>bin.units.filter(unit=>!unit.pinned).map(unit=>({bin,unit})));
    if(movable.length>300)break;
    for(let i=0;i<movable.length&&!changed;i++)for(let j=i+1;j<movable.length&&!changed;j++){
      const a=movable[i],b=movable[j];if(a.bin===b.bin||a.bin.count-a.unit.size+b.unit.size>teamSize||b.bin.count-b.unit.size+a.unit.size>teamSize)continue;
      const before=objective(bins);change(a.unit,a.bin,-1);change(b.unit,b.bin,-1);change(b.unit,a.bin,1);change(a.unit,b.bin,1);
      if(better(objective(bins),before)){a.bin.units.splice(a.bin.units.indexOf(a.unit),1,b.unit);b.bin.units.splice(b.bin.units.indexOf(b.unit),1,a.unit);changed=true;improvements++;}
      else {change(b.unit,a.bin,-1);change(a.unit,b.bin,-1);change(a.unit,a.bin,1);change(b.unit,b.bin,1);}
    }
    if(!changed)break;
  }
  const assignment=bins.flatMap(bin=>bin.units.flatMap(unit=>unit.rows.map(row=>({id:row.id,role:'member',team:bin.name}))));
  const summaries=bins.map(bin=>{const rows=bin.units.flatMap(unit=>unit.rows),values=rows.map(row=>scores[row.id]).filter(finite);return {name:bin.name,count:rows.length,players:rows.map(row=>row.player),knownCount:values.length,newPlayerCount:rows.length-values.length,knownTotal:values.reduce((sum,value)=>sum+value,0)};});
  return {ok:true,fingerprint:rosterFingerprint(items,teams),teamSize,includePending,items:assignment,teams:summaries,hasHistory,newPlayerCount,improvements,warnings:[...(!hasHistory?['没有可用历史成绩；本次仅平衡人数、新玩家分布与互选组队约束，不代表实力已平衡。']:[]),...(newPlayerCount?[`${newPlayerCount} 位缺少历史成绩的玩家标记为新玩家，仅参与人数与新玩家分布平衡，不计入已知历史合计，也不代表其历史得分为 0；不使用自评分换算成绩。`]:[])]};
}
export function validateSuggestion(plan,input){
  if(!plan?.ok||plan.fingerprint!==rosterFingerprint(input.items,input.teams))return '名单、队伍或固定安排已变化，请重新生成建议。';
  const prepared=prepare({...input,teamSize:plan.teamSize,includePending:plan.includePending});if(prepared.errors.length)return prepared.errors.join('；');
  const rows=plan.items,ids=new Set(),assignment=new Map(),counts=new Map(input.teams.map(team=>[team,0]));
  if(!Array.isArray(rows)||rows.length!==prepared.candidates.length)return '建议人数与当前范围不一致，请重新生成。';
  const candidates=new Map(prepared.candidates.map(row=>[row.id,row]));
  for(const row of rows){const current=candidates.get(row.id);if(!current||ids.has(row.id)||row.role!=='member'||!counts.has(row.team))return '建议包含无效、重复玩家或未知队伍。';if(fixed(current)&&current.team!==row.team)return '建议不能移动已有邀请的固定成员。';ids.add(row.id);assignment.set(row.id,row.team);counts.set(row.team,counts.get(row.team)+1);}
  if([...counts.values()].some(count=>count>plan.teamSize))return '建议超过每队容量，请重新生成。';
  for(const unit of prepared.units)if(new Set(unit.rows.map(row=>assignment.get(row.id))).size!==1)return '建议拆散了互选必组玩家，请重新生成。';
  return null;
}

export function rosterStrengthSummary(items,teams,scores={}){
  const members=items.filter(row=>!row.isDebug&&row.role==='member'&&teams.includes(row.team));
  const known=members.map(row=>scores[row.id]).filter(finite),hasHistory=known.length>0;
  const summaries=teams.map(name=>{
    const rows=members.filter(row=>row.team===name),values=rows.map(row=>scores[row.id]).filter(finite);
    const knownCount=values.length,newPlayerCount=rows.length-knownCount,knownTotal=values.reduce((sum,value)=>sum+value,0);
    return {name,count:rows.length,knownCount,newPlayerCount,knownTotal};
  });
  return {hasHistory,count:members.length,teams:summaries,spread:hasHistory?Math.max(...summaries.map(team=>team.knownTotal))-Math.min(...summaries.map(team=>team.knownTotal)):null};
}
