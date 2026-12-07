import bridge from './site-bridge.cjs';
import {HttpError} from './validation.mjs';

const uuid=value=>typeof value==='string'&&/^(?:[a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/i.test(value)?value.replaceAll('-','').toLowerCase():null;
const validName=value=>typeof value==='string'&&/^[A-Za-z0-9_]{1,16}$/.test(value);
function beijingTime(value){
  if(typeof value!=='string'||!value)return NaN;
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(value)?value:value+'+08:00');
}

// Admin-only callers supply the round ID. Candidate identities are selected
// from server-side submissions, never accepted from the browser query.
export function createRosterHistory(db,rounds,{getLink,request=bridge.request,env=process.env,clock=Date.now}={}){
  function configuration(){
    if(!env.SRC_LIVE_INTERNAL_URL||!env.SRC_SITE_BRIDGE_KEY)throw new HttpError(503,'历史成绩联动尚未配置，请通过整合启动器启动网站');
    let url;try{url=new URL(env.SRC_LIVE_INTERNAL_URL);}catch{}
    if(!url||!['http:','https:'].includes(url.protocol)||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password)throw new HttpError(503,'历史成绩联动地址无效');
    return url.origin;
  }
  function identities(roundId){
    const rows=db.prepare('SELECT id,player,player_uuid FROM submissions WHERE round_id=? AND is_debug=0 ORDER BY id').all(roundId);
    const hasPlayers=!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='players'").get();
    const known=db.prepare('SELECT DISTINCT player_uuid,player FROM submissions WHERE is_debug=0 AND player_uuid IS NOT NULL').all();
    const accounts=hasPlayers?db.prepare('SELECT uuid,name FROM players').all():[];
    const ownerMap=new Map(),aliasMap=new Map();
    for(const row of [...known.map(row=>({uuid:row.player_uuid,name:row.player})),...accounts]){
      const id=uuid(row.uuid);if(!id||!validName(row.name))continue;
      const normalized=row.name.toLowerCase(),owners=ownerMap.get(normalized)||new Set();owners.add(id);ownerMap.set(normalized,owners);
      const aliases=aliasMap.get(id)||new Set();aliases.add(row.name);aliasMap.set(id,aliases);
    }
    return rows.filter(row=>validName(row.player)).map(row=>{
      let id=uuid(row.player_uuid);
      // An unbound legacy submission may use a unique verified account match.
      // Conflicting name claims are deliberately left without a UUID.
      if(!id){const owners=ownerMap.get(row.player.toLowerCase());if(owners?.size===1&&accounts.some(account=>uuid(account.uuid)===[...owners][0]&&account.name.toLowerCase()===row.player.toLowerCase()))id=[...owners][0];}
      const aliases=[...(aliasMap.get(id)||[])].filter(alias=>{const owners=ownerMap.get(alias.toLowerCase());return owners?.size===1&&owners.has(id)&&alias.toLowerCase()!==row.player.toLowerCase();}).slice(0,8);
      return {key:row.id,uuid:id,name:row.player,aliases};
    });
  }
  async function read(roundId){
    rounds.get(roundId);const link=getLink?.(roundId);
    if(link?.missing)throw new HttpError(409,'本届关联活动已移除，请先核对三站联动');
    const reference=link?.source_id?{sourceId:link.source_id}:{roundId};
    const form=rounds.form(roundId),times=(form.settings.events||[]).map(event=>beijingTime(event.date)).filter(Number.isFinite);
    const before=Math.min(clock(),...(times.length?times:[Infinity]));
    const requested=identities(roundId),bySubmissionId={},batches=[];let first=null,current=[];
    const queryFor=batch=>new URLSearchParams({...reference,before:String(before),players:JSON.stringify(batch)});
    for(const player of requested){
      if(current.length&&(current.length===32||queryFor([...current,player]).toString().length>7000)){batches.push(current);current=[];}
      current.push(player);
    }
    if(current.length||!batches.length)batches.push(current);
    for(const batch of batches){
      const query=queryFor(batch);
      const response=await request(configuration(),'/api/internal/site-roster-history?'+query);
      if(!response||response.available!==true||response.metric!=='average-event-personal-total'||!response.bySubmissionId||typeof response.bySubmissionId!=='object'||!['number','object'].includes(typeof response.teamSize)||response.teamSize!==null&&(!Number.isSafeInteger(response.teamSize)||response.teamSize<1||response.teamSize>8))throw new HttpError(503,'历史成绩响应无效，请稍后重试');
      if(first&&(response.linkedEventId!==first.linkedEventId||response.teamSize!==first.teamSize))throw new HttpError(409,'本届比赛配置已变化，请刷新分队页');
      first ||= response;
      for(const player of batch){
        const entry=response.bySubmissionId[player.key];
        if(!entry||entry.average!==null&&(typeof entry.average!=='number'||!Number.isFinite(entry.average)||entry.average<0)||!Number.isSafeInteger(entry.eventCount)||entry.eventCount<0||entry.average===null&&entry.eventCount!==0||entry.average!==null&&entry.eventCount===0)throw new HttpError(503,'历史个人分数据不完整，请稍后重试');
        Object.defineProperty(bySubmissionId,player.key,{value:entry,enumerable:true});
      }
    }
    return {...first,bySubmissionId};
  }
  return {read};
}
