'use strict';

const {escape}=require('./page-fragments');
const {defaults}=require('./content');
const TEAM_IDS=['red','orange','yellow','green','cyan','blue','purple','pink'];
function teamIcon(index) { return `/assets/stadium/${TEAM_IDS[index%TEAM_IDS.length]}.png`; }
function guide(items,copy=defaults().preparation) {
  return `<section class="content-section preparation-section" id="event-flow" aria-labelledby="preparation-title" tabindex="-1">
    <div class="section-shell prep-board" data-preparation>
      <div class="prep-intro"><p class="prep-eyebrow"${copy.eyebrow?'':' hidden'}>${escape(copy.eyebrow)}</p><h2 id="preparation-title">${escape(copy.title)}</h2><p class="prep-lead"${copy.lead?'':' hidden'}>${escape(copy.lead)}</p><img class="prep-emblem" src="/assets/src-main-logo.png" alt="" width="120" height="120"><nav class="prep-links" aria-label="${escape(copy.title)}"><a class="prep-notices-link" href="/notices/"><span><strong>通知公告</strong><small>赛事动态与最新消息</small></span><span aria-hidden="true">↗</span></a><a href="/pages/introduction/"><span data-preparation-label="introductionLabel">${escape(copy.introductionLabel)}</span><span aria-hidden="true">↗</span></a><a href="/notices/rules/"><span data-preparation-label="rulesLabel">${escape(copy.rulesLabel)}</span><span aria-hidden="true">↗</span></a><a href="/notices/registration/"><span data-preparation-label="registrationLabel">${escape(copy.registrationLabel)}</span><span aria-hidden="true">↗</span></a><a href="/games/"><span data-preparation-label="gamesLabel">${escape(copy.gamesLabel)}</span><span aria-hidden="true">↗</span></a></nav></div>
      <div class="prep-notes" data-preparation-notes>${items.map((item,index)=>`<article class="prep-note"><div class="prep-note-heading"><img src="${escape(item.icon||teamIcon(index))}" alt="" width="40" height="40"><h3>${item.url?`<a href="${escape(item.url)}">${escape(item.title)}<span aria-hidden="true">↗</span></a>`:escape(item.title)}</h3></div><p>${escape(item.body)}</p>${item.image||item.loopVideo?`<figure class="prep-media">${item.image?`<img src="${escape(item.image)}" alt="" loading="lazy">`:''}${item.loopVideo?`<video muted playsinline loop preload="none" data-src="${escape(item.loopVideo)}"${item.image?` poster="${escape(item.image)}"`:''}></video>`:''}</figure>`:''}</article>`).join('')}</div>
    </div>
  </section>`;
}
module.exports={guide,teamIcon};
