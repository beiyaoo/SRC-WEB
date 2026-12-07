import { normalizeTeam, TEAMS } from '../public/teams.js';
import { FORMAT } from '../public/catalog.js';

 
export function migrateTeamNames(store) {
  if(store.event.format!==FORMAT)return false;
  const originalEvent=store.event,originalPlayers=store.players;
  const event=structuredClone(originalEvent),players=new Map([...originalPlayers].map(([id,p])=>[id,{...p,team:normalizeTeam(p.team)}]));
  function renameKeys(value){
    if(!value)return value;const result={};
    for(const [name,score] of Object.entries(value)){const key=normalizeTeam(name);if(Object.hasOwn(result,key)&&JSON.stringify(result[key])!==JSON.stringify(score))throw Error('同一队伍存在两份不同成绩，请核对：'+key);Object.defineProperty(result,key,{value:score,enumerable:true,writable:true,configurable:true});}
    return result;
  }
  const t=event.tournament;
  if(t){
    t.archivedTeamScores=renameKeys(t.archivedTeamScores);
    for(const round of t.rounds||[])round.teamScores=renameKeys(round.teamScores);
    if(t.qualifiedOrder)t.qualifiedOrder=t.qualifiedOrder.map(normalizeTeam);
    if(t.final){t.final.teams=t.final.teams?.map(normalizeTeam);t.final.goals=renameKeys(t.final.goals);t.final.winner=normalizeTeam(t.final.winner);}
    for(const entry of t.log||[])if(typeof entry.message==='string')for(const team of TEAMS)entry.message=entry.message.replaceAll(team.aliases[0],team.name);
  }
  if(JSON.stringify(event)===JSON.stringify(originalEvent)&&[...players].every(([id,p])=>p.team===originalPlayers.get(id).team))return false;
  const backup=store.dataFile+'.before-team-names-v34';
  if(!store.storage.exists(backup)){const document=store.storage.read(store.dataFile);if(document)store.storage.write(backup,document);}
  store.event=event;store.players=players;
  try{store.markDirty();store.saveNow();}catch(error){store.event=originalEvent;store.players=originalPlayers;throw error;}
  return true;
}
