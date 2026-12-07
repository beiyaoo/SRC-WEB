import {HttpError} from './validation.mjs';

export function teamTemplateLoginReturn(input,env=process.env){
 if(input.site!=='tmlst')throw new HttpError(400,'登录返回站点不正确');
 let origin;
 try{
  origin=new URL(env.SRC_TMLST_PUBLIC_ORIGIN);
  const parent=env.SRC_PLAYER_COOKIE_DOMAIN;
  if(origin.protocol!=='https:'||origin.port||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||!parent||!origin.hostname.endsWith('.'+parent)||!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(origin.hostname))throw Error();
 }catch{throw new HttpError(503,'队伍模板域名尚未配置');}
 const next=input.next||'/';
 if(typeof next!=='string'||next.length>2000||!next.startsWith('/')||next.startsWith('//')||/[\\\u0000-\u0020\u007f]/.test(next))throw new HttpError(400,'登录返回路径不正确');
 const target=new URL(next,origin);
 if(target.origin!==origin.origin)throw new HttpError(400,'登录返回路径不正确');
 return target.href;
}
