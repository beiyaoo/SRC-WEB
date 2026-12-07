import {HttpError} from './validation.mjs';
import {registrationState} from '../public/registration-time.js';

export function createQqRegistrationSource(rounds, {getLink, env=process.env, clock=Date.now}={}) {
  return async function registration(roundId) {
    const row=rounds.get(roundId);
    if(row.archived_at || getLink?.(roundId)?.missing) throw new HttpError(409,'该赛事已归档或移除，请重新选择报名提醒');
    const form=rounds.form(roundId);
    let base;
    try {
      base=new URL(env.SRC_REGISTRATION_PUBLIC_URL);
      if(base.protocol!=='https:' || base.username || base.password || !base.hostname || ['localhost','127.0.0.1','[::1]'].includes(base.hostname)) throw Error();
    } catch { throw new HttpError(503,'请先配置报名站的 HTTPS 公网地址 SRC_REGISTRATION_PUBLIC_URL'); }
    const url=new URL('/apply',base.origin);
    url.searchParams.set('round',row.id);
    return {id:row.id,title:form.round.title,officialUrl:url.href,open:registrationState(form.settings,clock()).open,revision:String(form.revision)};
  };
}
