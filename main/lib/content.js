'use strict';
const notices=require('../public/data/notices.json');
const games=require('../public/data/games.json');
const filing=require('./site-filing.cjs');
const defaultMedia={noticeScene:'/assets/background.jpg',noticeCover:'',liveFallbackIcon:'/assets/stadium/blue.png',
  ...Object.fromEntries(['Red','Orange','Yellow','Green','Cyan','Blue','Purple','Pink'].map(team=>['hero'+team+'Icon','/assets/stadium/'+team.toLowerCase()+'.png']))};
const defaultPreparation={eyebrow:'SRC / PLAYER GUIDE',title:'活动指南',lead:'认识 SRC，做好准备，\n一起享受比赛。',introductionLabel:'SRC 简介',registrationLabel:'关于报名',rulesLabel:'参赛须知',gamesLabel:'游戏规则',gamesIntro:'SRC每一届都会包含多款原创设计的Minecraft小游戏，其大致分类可以涵盖PVP、移动、团队等。\n\n每一个具体的小游戏拥有独立目标、计分方式与胜负逻辑。\n\n下方为各游戏规则入口：'};
function defaultNoticeIcon(item,index=0) {
  const team=item?.slug==='rules'?'green':item?.slug==='registration'?'cyan':['green','cyan','blue','purple','pink'][index%5];
  return `/assets/stadium/${team}.png`;
}
function defaults() {
  return {
    notices:notices.map((item,index)=>({...structuredClone(item),published:true,image:'',icon:defaultNoticeIcon(item,index)})),
    media:{...defaultMedia},
    preparation:{...defaultPreparation},
    filing:filing.normalize(),
    games:games.map(item=>({...structuredClone(item),published:true,...(item.miniGames?{miniGames:item.miniGames.map(mini=>({...structuredClone(mini),published:true}))}:{})})),
    members:[],
    navigation:[['主页','/#home'],['活动指南','/#event-flow'],['游戏列表','/#games'],['往届冠军','/#champions'],['关于我们','/#about']].map(([label,url])=>({label,url,visible:true,newTab:false})),
    pages:structuredClone(require('../public/data/pages.json')), pageSettings:{notices:true,games:true,about:true,openSource:true},
    live:{url:'',disabled:true,title:'实时赛况',description:'本届队伍的积分变化、选手成绩和赛程进度会在此更新。'},
    unavailable:{title:'页面暂不可用',message:'这个地址没有公开内容，请返回首页继续浏览。',button:'返回首页'},
  };
}
function normalizeContent(value) {
  const base=defaults(),source=value||{};
  const result=Object.fromEntries(Object.keys(base).map(key=>[key,source[key]??base[key]]));
  result.media={...defaultMedia,...source.media};result.preparation={...defaultPreparation,...source.preparation};
  result.pageSettings={...base.pageSettings,...source.pageSettings};
  if(Array.isArray(result.navigation))result.navigation=result.navigation.filter(item=>!['/#notices','#notices'].includes(item?.url));
  result.live=Object.fromEntries(Object.keys(base.live).map(key=>[key,source.live?.[key]??base.live[key]]));
  result.unavailable={...base.unavailable,...source.unavailable};
  if(Array.isArray(result.notices))result.notices=result.notices.map((item,index)=>({image:'',icon:defaultNoticeIcon(item,index),...item}));
  result.filing=filing.normalize(value?.filing);
  return result;
}
function sanitizeContent(value) {
  const source=normalizeContent(value);
  const fail=message=>{throw new Error(message);};
  const text=(v,max,label,required=false)=>{if(typeof v!=='string'||v.length>max||(required&&!v.trim()))fail(`${label}${required?'不能为空，且':''}最多 ${max} 字`);return v.trim();};
  const liveUrl=v=>{try{const u=new URL(v);if(process.env.SRC_LOCAL_LIVE_ORIGIN && u.origin===process.env.SRC_LOCAL_LIVE_ORIGIN && u.pathname==='/' && !u.username && !u.password && !u.search && !u.hash)return u.href;}catch{}return url(v,'积分榜网址',true);};
  const url=(v,label,external=false)=>{const s=text(v||'',500,label);if(!s)return '';if(!external&&/^\/(?!\/)/.test(s)&&!/[\\\s"'<>`]/.test(s))return s;try{const u=new URL(s);if((external?u.protocol==='https:':['http:','https:'].includes(u.protocol))&&!u.username&&!u.password)return u.href;}catch{}fail(`${label}请使用${external?' HTTPS':' http(s) 或站内'}地址`);};
  const list=(v,max,label)=>{if(!Array.isArray(v)||v.length>max)fail(`${label}最多 ${max} 项`);return v;};
  const slug=(v)=>{if(typeof v!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v)||v.length>70)fail('访问标识请填写小写英文、数字或连字符（最多 70 字）');return v;};
  const sections=v=>list(v||[],30,'正文分段').map(s=>({title:text(s.title||'',100,'分段标题'),paragraphs:list(s.paragraphs||[],100,'正文段落').map(p=>text(p,4000,'段落'))}));
  const unique=items=>{if(new Set(items.map(i=>i.slug)).size!==items.length)fail('同一栏目的访问标识不能重复');return items;};
  const game=(g,mini=false)=>{const color=g.color||'#f6ecd7';if(!/^#[a-f0-9]{6}$/i.test(color))fail('游戏底色请填写六位十六进制颜色');return {slug:slug(g.slug),name:text(g.name,80,'游戏名称',true),category:text(g.category||'综合趣味类',60,'游戏分类',true),color,logo:url(g.logo,'游戏 Logo'),intro:text(g.intro||'',1200,'游戏简介'),sections:sections(g.sections),published:g.published!==false,...(!mini&&g.miniGames?{miniGames:unique(list(g.miniGames,30,'子游戏').map(x=>game(x,true)))}:{})};};
  try {
    const out={
      notices:unique(list(source.notices,80,'公告').map(n=>({slug:slug(n.slug),title:text(n.title,100,'公告标题',true),summary:text(n.summary||'',500,'公告摘要'),image:url(n.image,'公告封面'),icon:url(n.icon,'公告图标'),published:n.published!==false,sections:sections(n.sections),...(n.link?{link:{label:text(n.link.label||'',80,'链接文字'),href:url(n.link.href,'公告链接')}}:{})}))),
      media:Object.fromEntries(Object.keys(defaultMedia).map(key=>[key,url(source.media[key],'展示图片')])),
      preparation:{eyebrow:text(source.preparation.eyebrow,80,'活动指南小标题'),title:text(source.preparation.title,60,'活动指南标题',true),lead:text(source.preparation.lead,1200,'活动指南引导语'),gamesIntro:text(source.preparation.gamesIntro,1200,'游戏规则引导语'),...Object.fromEntries(['introductionLabel','registrationLabel','rulesLabel','gamesLabel'].map(key=>[key,text(source.preparation[key],60,'活动指南入口文字',true)]))},
      filing:filing.validate(value?.filing),
      games:unique(list(source.games,60,'游戏').map(g=>game(g))),
      members:list(source.members,40,'团队成员').map(m=>({id:text(m.id||'',64,'玩家 ID',!!m.published),role:text(m.role||'',80,'职务'),bio:text(m.bio||'',1200,'成员介绍'),skin:url(m.skin,'成员皮肤'),avatar:url(m.avatar,'成员头像'),pose:['fold','idle','wave','cheer','salute','run','hero','point'].includes(m.pose)?m.pose:'fold',published:!!m.published})),
      navigation:list(source.navigation,8,'顶部导航').map(n=>({label:text(n.label,20,'导航名称',true),url:url(n.url,'导航链接'),visible:n.visible!==false,newTab:!!n.newTab})),
      pages:unique(list(source.pages,30,'新页面').map(p=>({slug:slug(p.slug),title:text(p.title,100,'页面标题',true),published:!!p.published,type:p.type==='embed'?'embed':'article',url:url(p.url,'嵌入网址',true),sections:sections(p.sections)}))),
      pageSettings:Object.fromEntries(['notices','games','about','openSource'].map(k=>[k,source.pageSettings?.[k]!==false])),
      live:{title:text(source.live?.title||'实时赛况',80,'积分榜标题',true),description:text(source.live?.description||'',300,'积分榜说明'),url:liveUrl(source.live?.url),disabled:source.live?.disabled!==false},
      unavailable:{title:text(source.unavailable?.title||'页面暂不可用',100,'页面提示标题',true),message:text(source.unavailable?.message||'',500,'页面提示说明'),button:text(source.unavailable?.button||'返回首页',30,'返回按钮',true)},
    };
    const aliases=out.games.flatMap(g=>(g.miniGames||[]).map(m=>m.slug));
    if(new Set([...out.games.map(g=>g.slug),...aliases]).size!==out.games.length+aliases.length)fail('游戏与子游戏的访问标识不能重复');
    return {content:out};
  }catch(error){return {error:error.message};}
}
module.exports={defaults,normalizeContent,sanitizeContent,defaultNoticeIcon};
