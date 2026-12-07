'use strict';

const {escape}=require('./page-fragments');
function renderHeader(navigation,source) {
  const actions=(source.match(/<div class="topbar-actions">[\s\S]*?<\/div>/)?.[0]||'').replace(/<a\b[^>]*\bid="btn-live-top"[^>]*>/i,tag=>tag.replace(/\s(?:aria-label|title)\s*=\s*(["']).*?\1/gi,'').replace(/>$/,' aria-label="观看赛事直播" title="赛事直播">'));
  function siteUrl(name,fallback) {
    const anchor=[...source.matchAll(/<a\b[^>]*>/gi)].find(([tag])=>tag.match(/\bdata-src-site\s*=\s*(["'])(.*?)\1/i)?.[2]===name);
    const href=anchor?.[0].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2];
    try {
      const url=new URL((href||'').replace(/&amp;/gi,'&'));
      if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)return escape(url.href);
    } catch {   }
    return fallback;
  }
  const mainUrl=siteUrl('main','http://127.0.0.1:5173/');
  const liveUrl=siteUrl('live','http://127.0.0.1:8787/');
  const registrationUrl=siteUrl('registration','http://127.0.0.1:5175/');
  const links=navigation.filter(item=>item.visible);
  return `<header class="topbar src-masthead src-sidebar" id="topbar">
    <div class="masthead-main">
      <a class="topbar-brand" data-src-site="main" href="/" aria-label="超级兔子联赛主页"><span class="masthead-badge"><img class="topbar-mark" src="/assets/src-main-logo.png" alt="" width="56" height="56"></span><span class="masthead-brand-copy"><strong class="topbar-title">超级兔子联赛</strong><span>Super Rabbit Competition</span></span></a>
      <button class="masthead-menu-toggle" type="button" aria-expanded="false" aria-controls="masthead-panel" aria-label="展开导航"><span class="masthead-menu-label">导航</span><span class="masthead-menu-lines" aria-hidden="true"><span></span><span></span></span></button>
    </div>
    <div class="masthead-panel" id="masthead-panel"><div class="masthead-panel-inner">
      <p class="masthead-directory-label">探索 SRC</p>
      <nav class="section-nav" id="section-nav" aria-label="首页板块导航"><span class="nav-indicator" id="nav-indicator" hidden aria-hidden="true"></span>${links.map((item,index)=>`<a class="section-nav-link" data-nav="${escape(item.url?.startsWith('/#')?item.url.slice(2):item.url==='/'?'home':(item.url||'/404/').split('/')[1])}" href="${escape(item.url||'/404/')}"${item.newTab?' target="_blank" rel="noopener noreferrer"':''}><span class="masthead-nav-index" aria-hidden="true">${String(index+1).padStart(2,'0')}</span><span class="masthead-page-label">${escape(item.label)}</span></a>`).join('')}</nav>
      <div class="masthead-destinations"><nav class="src-site-navigation" aria-label="SRC 网站切换"><div class="src-site-navigation-inner"><a class="masthead-home" data-src-site="main" href="${mainUrl}" target="_top" aria-current="page"><span>主站首页</span></a><a class="masthead-stream" data-src-site="live" href="${liveUrl}" target="_top"><span class="masthead-stream-dot" aria-hidden="true"></span><span>Live 赛况</span></a><a class="masthead-register" data-src-site="registration" href="${registrationUrl}" target="_top"><span>赛事报名</span><span aria-hidden="true">↗</span></a></div></nav></div>
      <div class="masthead-utilities"><span class="masthead-community-label">关注我们</span>${actions}</div>
    </div></div>
  </header>`;
}
module.exports={renderHeader};
