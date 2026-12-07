import {rosterPublication, publishRosterTeams} from './roster-publication.js';

export function createRosterPublicationRoutes({leagues, bridge, access, readJsonBody, sendJson, fail, mutationAllowed=()=>true}) {
  const adminPath=/^\/api\/v1\/admin\/events\/([^/]+)\/roster-publication$/;
  function selectedStore(reference) {
    const keys=Object.keys(reference);
    if(keys.length!==1||!['sourceId','roundId'].includes(keys[0]))fail('请选择唯一的关联赛事或报名届次',400);
    const key=keys[0],value=reference[key];
    if(typeof value!=='string'||!value||value.length>100||/[\u0000-\u001f]/.test(value))fail('关联赛事编号不正确',400);
    const stores=[...leagues.stores.values()].filter(store=>!store.event.siteLink?.missing&&(key==='sourceId'?store.event.siteLink?.sourceId===value:store.event.registrationImport?.roundId===value||store.event.siteLink?.registrationRoundId===value));
    if(stores.length!==1)fail(stores.length?'本届关联了多个 Live 赛事，请先在 Live 后台核对':'尚未找到本届关联的 Live 赛事，请先同步或导入报名名单',409);
    return stores[0];
  }
  return async function handle(req,res,url) {
    const internal=url.pathname==='/api/internal/site-roster-publication',match=adminPath.exec(url.pathname);
    if(!internal&&!match)return false;
    res.setHeader('Cache-Control','private, no-store');res.setHeader('Vary','Cookie');
    let store,input;
    if(internal) {
      if(!bridge.authorized(req))fail('无权访问',403);
    } else {
      const player=await access.accountSession(req);
      if(!player)fail('请登录具有管理员权限的玩家账号后公布分队',401);
      if(player.admin!==true)fail('仅管理员玩家账号可查看或公布分队',403);
      if(!access.sameOrigin(req))fail('请求来源不正确',403);
      if(url.searchParams.size)fail('公布分队接口不接受额外参数',400);
      store=leagues.get(decodeURIComponent(match[1]),true);
    }
    if(!['GET','POST'].includes(req.method)) {sendJson(res,405,{ok:false,error:'请使用 GET 或 POST 请求'},{Allow:'GET, POST'});return true;}
    if(req.method==='POST') {
      if(url.searchParams.size)fail('请在请求内容中选择赛事',400);
      if(!internal&&(!req.headers.origin||!access.sameOrigin(req)))fail('请从本网站的管理页面公布分队',403);
      if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail('请使用 JSON 请求',415);
      if(!internal&&!mutationAllowed(req))fail('操作过于频繁，请稍后再试',429);
      input=await readJsonBody(req,4096);
      if(!input||typeof input!=='object'||Array.isArray(input))fail('请使用 JSON 对象提交公布分队操作',400);
      if(internal) {
        const {sourceId,roundId,...action}=input;
        store=selectedStore({...('sourceId'in input?{sourceId}:{}),...('roundId'in input?{roundId}:{})});input=action;
      }
      const result=publishRosterTeams(store,input);leagues.emit('events');
      sendJson(res,200,{ok:true,...result});return true;
    }
    if(internal) {
      if([...url.searchParams.keys()].some(key=>!['sourceId','roundId'].includes(key))||[...url.searchParams.keys()].some(key=>url.searchParams.getAll(key).length!==1))fail('请选择唯一的关联赛事或报名届次',400);
      store=selectedStore(Object.fromEntries(url.searchParams));
    }
    sendJson(res,200,{ok:true,...rosterPublication(store)});return true;
  };
}
