import {deadlineTimestamp, registrationState} from './registration-time.js';

function priority(round, now) {
  const settings=round.settings||round;
  const state=registrationState(settings,now);
  const status=round.status|| (state.paused?'已暂停':state.expired?'已截止':state.upcoming?'即将开始':state.open?'正在报名':'');
  const cancelled=['cancelled','canceled'].includes(settings.registrationControl)||['已取消','已撤销'].includes(status);
  const paused=state.paused||status==='已暂停';
  const dates=(settings.events||[]).map(event=>deadlineTimestamp(event.date)).filter(Number.isFinite);
  const future=dates.filter(date=>date>now);
  const next=future.length?Math.min(...future):null;
  const statusOrder=status==='正在报名'?0:status==='即将开始'?1:status==='已截止'?2:3;
  const draft=!settings.open&&!dates.length&&!Number.isFinite(deadlineTimestamp(settings.registrationStart))&&status==='即将开始';
  // A registration deadline can precede the match: keep that match visible until it starts.
  // Creating an unscheduled draft must not replace an existing published edition.
  const group=cancelled?6:draft?5:paused?4:next!==null?0:statusOrder<2?1:2;
  return {group,statusOrder,next,last:dates.length?Math.max(...dates):0,created:Date.parse(round.createdAt)||0};
}

export function sortRounds(rounds, now=Date.now()) {
  return rounds.map(round=>({round,rank:priority(round,now)})).sort((a,b)=>{
    const x=a.rank,y=b.rank;
    return x.group-y.group||(x.group===0?x.next-y.next:0)||x.statusOrder-y.statusOrder||y.last-x.last||y.created-x.created||String(a.round.id).localeCompare(String(b.round.id));
  }).map(({round})=>round);
}
