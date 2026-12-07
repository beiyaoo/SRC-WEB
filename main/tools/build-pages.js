'use strict';

 
const fs = require('fs');
const path = require('path');
const {TEAMS} = require('../../live/public/teams.js');
const copyFormat=require('../lib/copy-format.cjs');
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const ASSETS = {
  '/css/style.css':15, '/css/pages.css':30, '/css/interaction.css':7,
  '/css/content.css':8, '/css/sky.css':7, '/css/theme.css':7, '/css/game-ribbon.css':4,
  '/css/stadium.css':4, '/css/forest.css':13, '/css/masthead.css':7, '/css/licenses.css':2, '/css/preparation.css':5, '/css/unavailable.css':2,
  '/css/home-extras.css':8, '/site-navigation.css':2,
  '/js/theme.js':8, '/js/page-transition.js':13, '/site-navigation.js':321,
  '/js/sidebar.js':5, '/js/site.js':31, '/js/app.js':24,
  '/js/preparation.js':3, '/js/champions.js':28,
  '/js/embeds.js':4, '/js/about-team.js':3, '/js/home-motion.js':7, '/js/resources.js':4, '/js/game-ribbon.js':3,
  '/site-filing.css':2, '/site-filing.js':1, '/account.css':3, '/account.js':3, '/theme-light.css':4
};
const style = name => `<link rel="stylesheet" href="${name}?v=${ASSETS[name]}">`;
const script = (name,defer=false) => `<script src="${name}?v=${ASSETS[name]}"${defer?' defer':''}></script>`;

 
function pageAssets(html,home) {
  const sourcePortal=html.includes('data-page="open-source"');
  const styles = ['/css/style.css','/css/pages.css',
    ...(home?['/site-navigation.css','/css/interaction.css']:[]),
    '/css/content.css','/css/sky.css','/css/theme.css','/css/unavailable.css',
    ...(home?['/css/stadium.css','/css/preparation.css']:['/site-navigation.css']),
    '/css/forest.css','/css/masthead.css','/site-filing.css',...(home||sourcePortal?['/css/home-extras.css']:[]),
    ...(html.includes('data-page="licenses"')?['/css/licenses.css']:[]),'/account.css','/theme-light.css',
    ...(html.includes('data-game-ribbon')?['/css/game-ribbon.css']:[])];
  const scripts = ['/js/site.js',...(home?['/js/app.js','/js/preparation.js','/js/champions.js']:[]),
    '/js/embeds.js','/js/about-team.js',...(home?['/js/home-motion.js']:[]),...(sourcePortal?['/js/resources.js']:[]),...(html.includes('data-game-ribbon')?['/js/game-ribbon.js']:[])];
  return html
    .replace(/(?:<link\b[^>]*>|<script\b[^>]*>\s*<\/script>)\s*/g,tag=>{
      const url=tag.match(/\b(?:href|src)="([^"]+)"/)?.[1].split('?')[0];
      return Object.hasOwn(ASSETS,url)?'':tag;
    })
    .replace('<html lang="zh-CN">','<html lang="zh-CN" class="forest-ui">')
    .replace('<head>','<head>'+script('/js/theme.js'))
    .replace(/<body\b([^>]*)>/,(match,attributes)=>'<body'+attributes.replace(/\sdata-src-site="[^"]*"/g,'')+' data-src-site="main">')
    .replace('</head>',styles.map(style).join('')+script('/js/page-transition.js')+script('/site-navigation.js',true)+script('/js/sidebar.js',true)+script('/site-filing.js',true)+script('/account.js',true)+'</head>')
    .replace('</body>',scripts.map(name=>script(name)).join('\n')+'\n</body>');
}

function renderPages(content=require('../lib/content').defaults(),eventFlow=JSON.parse(fs.readFileSync(path.join(PUBLIC,'data/event-flow.json'),'utf8'))) {
const {unavailable,embed,divider,escape}=require('../lib/page-fragments');
const stadium=require('../lib/home-stadium');
const preparation=content.preparation||require('../lib/content').defaults().preparation;
const output=new Map();
const games=content.games.filter(g=>g.published!==false).map(g=>({...g,miniGames:g.miniGames?.filter(m=>m.published!==false)}));
const notices=content.notices.filter(n=>n.published!==false);
const homePath = path.join(PUBLIC, 'index.html');
let home = fs.readFileSync(homePath, 'utf8').replace(/\r\n?/g, '\n');
const resourceDialog=fs.readFileSync(path.join(ROOT,'lib/resource-dialog.html'),'utf8');
home=home.replace(/<a\b[^>]*id="btn-github"[\s\S]*?<\/a>\s*<button\b[^>]*id="btn-resource-pack"[\s\S]*?<\/button>/,`<a class="btn btn-glass btn-open-source" id="btn-open-source" href="/open-source/"><span class="btn-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/></svg></span><span class="btn-text">开源入口</span><span class="quick-link-arrow" aria-hidden="true">↗</span></a>`);
home=home.replace(/<dialog\b[^>]*id="resource-dialog"[\s\S]*?<\/dialog>/,'');
home=home.replace(/<a\b[^>]*\bid="btn-open-source"[^>]*>/,tag=>{
  const visible=tag.replace(/\s+hidden(?:="[^"]*")?/g,'');
  return content.pageSettings?.openSource===false?visible.replace(/>$/,' hidden>'):visible;
});
const header=require('../lib/header').renderHeader(content.navigation,home);
home=home.replace(/<nav class="src-site-navigation"[\s\S]*?<\/nav>/g,'');
home=home.replace(/<header\b[\s\S]*?<\/header>/,header);
home=home.replace(/(<span data-preparation-cue>)[\s\S]*?(<\/span>)/,(_,start,end)=>start+escape(preparation.title)+end);
home=home.replace(/<div class="forest-hero-teams"[\s\S]*?<\/div>/,`<div class="forest-hero-teams" role="group" aria-label="参赛队伍">${TEAMS.map(team=>`<span class="hero-team" style="--hero-team-color:${escape(team.color)}"><button class="hero-team-button" type="button" aria-label="${escape(team.name)}" aria-expanded="false" aria-controls="hero-team-${escape(team.id)}" aria-describedby="hero-team-${escape(team.id)}"><img src="${escape(content.media?.['hero'+team.id[0].toUpperCase()+team.id.slice(1)+'Icon']||'/assets/stadium/'+team.id+'.png')}" alt="" width="24" height="24"></button><span class="hero-team-speech" id="hero-team-${escape(team.id)}" role="tooltip" hidden><span class="hero-team-voice">我们是</span><strong>${escape(team.name)}</strong></span></span>`).join('')}</div>`);
const loader = `<div class="page-loader" id="page-loader" role="status" aria-live="polite" aria-hidden="true"><div class="loader-content"><img src="/assets/src-main-logo.png" alt="SRC 联赛" width="128" height="56"><span class="loader-track" aria-hidden="true"><span></span></span><span class="loader-label">正在加载…</span></div></div>`;

function ending(home=false) {
  return `${divider('footer-transition')}
<footer class="site-footer" id="site-footer" aria-labelledby="footer-title"><div class="section-shell">
  <div class="footer-hub"><div class="footer-signature"><a class="footer-brand" href="/" aria-label="SRC 联赛主页"><img class="footer-logo" src="/assets/src-main-logo.png" alt="SRC 联赛" width="72" height="72"></a><div><p class="section-eyebrow">SRC / KEEP PLAYING</p><h2 id="footer-title">期待你的加入！</h2><p>即是参与比赛，更是享受游戏</p></div></div>
  <div class="footer-community"><a data-footer-link="qqGroup" aria-disabled="true"><span><small>找到你的队友</small><strong>加入 QQ 社区</strong></span><b aria-hidden="true">↗</b></a><a data-footer-link="bilibili" aria-disabled="true"><span><small>收藏精彩瞬间</small><strong>在 bilibili 关注我们</strong></span><b aria-hidden="true">↗</b></a></div></div>
  <div class="footer-directory"><span>Super Rabbit Competition</span><nav aria-label="页尾导航">${home?'':'<a href="/notices/">通知公告</a>'}<a href="/games/">游戏列表</a><a href="/#champions">往届冠军</a><a href="/about/">关于我们</a><a data-footer-link="live" aria-disabled="true">赛事直播 ↗</a><a href="/licenses/">第三方开源声明</a></nav></div>
  <div class="footer-bottom"><small>© <span data-footer-year>2026</span> SRC 联赛</small><nav aria-label="页脚附加链接"><a href="/#home">回到起点 ↑</a></nav></div>
  ${require('../lib/site-filing.cjs').render(content.filing)}
</div></footer>`;
}

function shell(title, page, content, theme) {
  return `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(title)} | SRC 联赛</title><meta name="theme-color" content="#090c13">
<link rel="icon" href="/assets/src-main-logo.png" type="image/png"></head>
<body data-page="${page}" class="inner-page theme-${theme}">
${loader}
${header}
<main class="subpage">${content}</main>
${ending()}
</body></html>
`;
}
function save(route, html) {
  output.set('/'+route.replace(/^\/+|\/+$/g,'')+'/',html);
}
function breadcrumb(items) {
  return `<nav class="breadcrumb" aria-label="面包屑"><a href="/">主页</a>${items.map(([title,href])=>`<span aria-hidden="true">/</span>${href?`<a href="${href}">${escape(title)}</a>`:`<span aria-current="page">${escape(title)}</span>`}`).join('')}</nav>`;
}
function heading(title, extra = '') { return `<div class="section-heading"><h1 id="page-title" tabindex="-1">${escape(title)}</h1>${extra}</div>`; }
function noticeImage(notice) {
  const src=notice.image||content.media?.noticeCover;
  return src?` style="--notice-image:url(${escape(JSON.stringify(src))})"`:'';
}
function noticeCards() {
  return `<div class="notice-list">${notices.map(notice=>`<article class="notice-card" data-reveal>
    <a class="notice-cover"${noticeImage(notice)} href="/notices/${notice.slug}/" aria-label="查看${escape(notice.title)}"><span class="notice-label">公告</span><span class="cover-arrow" aria-hidden="true">↗</span></a>
    <div class="notice-card-copy"><h3><a href="/notices/${notice.slug}/">${escape(notice.title)}</a></h3><p>${escape(notice.summary)}</p><a class="notice-read" href="/notices/${notice.slug}/">查看公告 <span class="notice-arrow" aria-hidden="true">↗</span></a></div>
  </article>`).join('')}</div>`;
}
function marquee(id) {
  const rows=Array.from({length:3},(_,row)=>games.filter((_,index)=>index%3===row)).filter(row=>row.length);
  return `<div class="game-ribbon" id="${id}" data-game-ribbon><div class="section-shell game-ribbon-toolbar"><p>挑一个游戏，看看怎么玩。</p></div><div class="game-ribbon-window"><div class="game-ribbon-bands" id="${id}-bands">${rows.map((row,index)=>`<div class="game-ribbon-lane" data-ribbon-direction="${index%2?-1:1}" role="region" aria-label="第${index+1}排游戏，左右滑动浏览" tabindex="0"><div class="game-ribbon-track"><div class="game-ribbon-group">${row.map(game=>`<a class="game-ribbon-card" href="/games/${escape(game.slug)}/"><span class="game-ribbon-meta"><small>${escape(game.category)}</small><span aria-hidden="true">↗</span></span><span class="game-ribbon-art"><img src="${escape(game.logo)}" alt="" width="100" height="100" loading="lazy"></span><strong>${escape(game.name)}</strong>${game.miniGames?`<span class="game-ribbon-subtitle">${game.miniGames.length} 个子游戏</span>`:''}</a>`).join('')}</div></div></div>`).join('')}</div></div></div>`;
}
function gameList() {
  return `<section class="section-shell catalog-section" aria-labelledby="all-games-title"><h2 id="all-games-title">全部游戏</h2><div class="game-catalog">${games.map(game=>`<a class="catalog-card" href="/games/${escape(game.slug)}/"><span class="catalog-art" style="--tile-color:${escape(game.color)}"><img src="${escape(game.logo)}" alt="" width="100" height="100" loading="lazy"></span><span class="catalog-copy"><small>${escape(game.category)}${game.miniGames?.length?` · ${game.miniGames.length} 个子游戏`:''}</small><strong>${escape(game.name)}</strong><span class="catalog-arrow" aria-hidden="true">↗</span></span></a>`).join('')}</div></section>`;
}
function paragraphs(lines) {
  return lines.map(line=>`<p>${copyFormat.paragraph(line)}</p>`).join('');
}
function rulesSections(sections,game=false) {
  return sections.map(section=>`<section class="rule-section"><h2>${escape(section.title)}</h2>${section.paragraphs.length?section.paragraphs.map(line=>`<p>${copyFormat.paragraph(line,game)}</p>`).join(''):`<p class="pending-copy">${escape(section.title)}待补充。</p>`}</section>`).join('');
}

function teamShowcase() {
  return `<div class="team-showcase" data-team-showcase><div class="team-feature" aria-live="polite"><div class="team-stage"><div class="team-empty-figure" aria-hidden="true"><i></i><b></b></div></div><div class="team-identity"><h3 data-member-id>成员资料待填写</h3><span data-member-role>—</span></div><p class="team-bio" data-member-bio>团队介绍即将更新。</p></div><div class="team-roster" role="group" aria-label="选择团队成员"><p class="team-roster-empty">成员列表即将更新</p></div></div>`;
}
function gameOverview() {
  return preparation.gamesIntro?`<div class="game-overview">${paragraphs(preparation.gamesIntro.split(/\n\s*\n/).filter(Boolean))}</div>`:'';
}
const homeContent = `<div class="page-content">
  ${divider('divider-hero')}
  ${stadium.guide(eventFlow,preparation)}
  ${divider('divider-flow')}
  <section class="content-section games-section" id="games" aria-labelledby="games-title" tabindex="-1">
    <div class="section-shell"><div class="section-heading heading-with-link" data-reveal><h2 id="games-title">${escape(preparation.gamesLabel)}</h2><a class="section-link" href="/games/">查看全部游戏 <span aria-hidden="true">↗</span></a></div></div>
    <div class="section-shell">${gameOverview()}</div>
    ${marquee('home-games-marquee')}
  </section>
  ${divider('divider-games')}
  <section class="content-section champions-section" id="champions" aria-labelledby="champions-title" tabindex="-1">
    <div class="section-shell"><div class="section-heading heading-with-link"><h2 id="champions-title">往届冠军</h2><label class="champion-season-select" hidden>正赛届次 <select aria-label="选择正赛冠军届次" id="champion-season"></select></label></div>
    <div id="champion-display"><article class="champion-main"><div class="champion-card-heading"><div><p class="section-eyebrow">CHAMPIONS</p><h3>正赛</h3></div><span class="champion-season-label">资料待填写</span></div><div class="champion-team">${Array.from({length:3},()=>`<div class="champion-player"><span class="champion-id">—</span><div class="champion-model"><div class="player-placeholder" aria-label="队员资料待填写"><i></i><span></span><b></b></div></div></div>`).join('')}</div></article></div><div class="champion-fun-history"><div class="heading-with-link"><h3>B 系列赛 · 往届冠军</h3><label class="champion-season-select" hidden>B 赛届次 <select aria-label="选择 B 系列赛冠军届次" id="champion-fun-season"></select></label></div><div id="champion-fun-display"><article class="champion-fun"><span class="champion-empty">资料待填写</span></article></div></div></div>
  </section>
  ${divider('divider-champions')}
  <section class="content-section about-section" id="about" aria-labelledby="about-title" tabindex="-1"><div class="section-shell"><div class="section-heading heading-with-link" data-reveal><h2 id="about-title">关于我们</h2><a class="section-link" href="/about/">查看板块 <span aria-hidden="true">↗</span></a></div>${teamShowcase()}</div></section>
</div>
`;
const start=home.indexOf('<div class="page-content">');
const end=home.indexOf('</main>',start);
if(start<0||end<0) throw Error('首页内容区不存在');
home=home.slice(0,start)+homeContent+home.slice(end);
 
home=home.replace(/<div class="page-loader"[\s\S]*?<\/div><\/div>\s*/g,'')
  .replace(/(<body\b[^>]*>)/,'$1\n'+loader);
home=home.replace(/<div class="[^"]*\bfooter-transition\b[^"]*"[^>]*>[\s\S]*?<\/div>\s*/g,'').replace(/<footer class="site-footer"[\s\S]*?<\/footer>\s*/g,'');
home=home.replace(/<\/main>\s*/,'</main>\n'+ending(true)+'\n');
output.set('/',home);

save('notices',shell('通知公告','notices',`<div class="section-shell">${breadcrumb([['通知公告']])}${heading('通知公告')}${noticeCards()}</div>`,'orange'));
for(const notice of notices) {
  save('notices/'+notice.slug,shell(notice.title,'notices',`<div class="article-shell">${breadcrumb([['通知公告','/notices/'],[notice.title]])}<article class="notice-article"><div class="notice-article-cover"${noticeImage(notice)}></div><div class="article-copy"><span class="notice-label">公告</span>${heading(notice.title)}<p class="article-intro">${notice.slug==='rules'?'<strong>'+copyFormat.inline(notice.summary)+'</strong>':copyFormat.inline(notice.summary)}</p>${rulesSections(notice.sections)}${notice.link?`<a class="section-link"${notice.slug==='registration'?' data-footer-link="register"':''} href="${escape(notice.link.href)}">${escape(notice.link.label)} ↗</a>`:''}</div></article></div>`,'orange'));
}
save('games',shell(preparation.gamesLabel,'games',`<div class="section-shell">${breadcrumb([['游戏列表']])}${heading(preparation.gamesLabel)}${gameOverview()}</div>${gameList()}`,'white'));
for(const game of games) {
  const text = JSON.stringify(game.sections)+JSON.stringify(game.miniGames||[]);
  const hasUnconfirmed = /[？?]/.test(text);
  const subgames = (game.miniGames||[]).map(mini=>`<section class="minigame-section" id="${mini.slug}" tabindex="-1"><div class="minigame-heading">${mini.logo?`<img src="${mini.logo}" alt="${escape(mini.name)} Logo" width="72" height="72" style="--tile-color:${mini.color}">`:''}<h2 class="minigame-title">${escape(mini.name)}</h2><span>兔叽轰趴 子游戏</span></div>${rulesSections(mini.sections,true)}</section>`).join('');
  save('games/'+game.slug,shell(game.name,'games',`<div class="section-shell">${breadcrumb([['游戏列表','/games/'],[game.name]])}<article class="game-detail"><header class="game-detail-heading"><div class="game-detail-logo" style="--tile-color:${game.color}"><img src="${game.logo}" alt="${escape(game.name)} Logo" width="1024" height="1024"></div><div><p class="game-category">${escape(game.category)}</p>${heading(game.name)}${game.intro?`<p class="game-intro">${escape(game.intro)}</p>`:''}${game.parent?'<a class="section-link" href="/games/bunny-party/">兔叽轰趴 子游戏 ↗</a>':''}${hasUnconfirmed?'<p class="pending-copy">规则中标为“？”的内容待确认。</p>':''}</div></header><div class="game-detail-body">${rulesSections(game.sections,true)}${subgames}</div></article><a class="section-link back-to-games" href="/games/">← 返回游戏列表</a></div>`,'white'));
}
 
for (const game of games) for (const mini of game.miniGames || []) {
  if (!mini.logo) continue;
  const destination = `/games/${game.slug}/#${mini.slug}`;
  save('games/'+mini.slug,`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(mini.name)} | ${escape(game.name)}</title><meta http-equiv="refresh" content="0;url=${destination}"><link rel="canonical" href="${destination}"></head><body><a href="${destination}">查看${escape(game.name)}中的${escape(mini.name)}</a></body></html>`);
}
save('about',shell('关于我们','about',`<div class="section-shell">${breadcrumb([['关于我们']])}${heading('关于我们')}${teamShowcase()}</div>`,'dark'));
save('open-source',shell('开源入口','open-source',`<div class="section-shell source-portal">${breadcrumb([['开源入口']])}${heading('开源入口')}<p class="source-portal-lead">查看项目源码、提交记录与资源包公示。</p><div class="source-portal-grid"><a class="source-portal-card" href="/open-source/code"><span class="section-eyebrow">SRC / CODE</span><h2>代码仓库 <span aria-hidden="true">↗</span></h2><p>浏览源码和版本记录，下载项目文件。</p></a><button class="source-portal-card" id="btn-resource-pack" type="button" aria-haspopup="dialog" aria-controls="resource-dialog"><span class="section-eyebrow">SRC / RESOURCE PACK</span><h2><span class="btn-text">资源包公示</span> <span aria-hidden="true">↗</span></h2><p>查看当前存档及资源使用说明。</p></button></div><p class="resource-link-status" id="resource-link-status" role="status" hidden></p><a class="section-link" href="/licenses/">第三方开源声明 ↗</a></div>${resourceDialog}`,'dark'));
save('licenses',shell('第三方开源许可','licenses',`<div class="section-shell licenses-page">${breadcrumb([['第三方开源许可']])}${heading('第三方开源许可')}${require('../lib/third-party-licenses').renderLicenses()}</div>`,'white'));
const errorPage=shell(content.unavailable.title,'unavailable',unavailable(content.unavailable),'white');
save('404',errorPage);
for(const page of content.pages) save('pages/'+page.slug,page.published?shell(page.title,'custom',`<div class="section-shell">${breadcrumb([[page.title]])}${heading(page.title)}${page.type==='embed'?embed('page:'+page.slug,content.unavailable):'<div class="custom-page-copy">'+rulesSections(page.sections)+'</div>'}</div>`,'white'):errorPage);
for(const group of ['notices','games','about']) if(!content.pageSettings[group]) for(const route of output.keys()) if(route.startsWith('/'+group+'/'))output.set(route,errorPage);
for (const [route,html] of output) {
   
  if (!html.includes('http-equiv="refresh"')) output.set(route,pageAssets(html,route==='/'));
}
return output;
}
module.exports={renderPages};
if(require.main===module) {
  require('../lib/third-party-licenses').syncLicenseFiles();
  const state=process.env.SRC_STATE_DIR||(fs.existsSync(path.join(ROOT,'../data/storage-layout.json'))?path.resolve(ROOT,'../data/main'):ROOT);
  const configFile=path.join(state,'config/site.json');
  const config=fs.existsSync(configFile)?JSON.parse(fs.readFileSync(configFile,'utf8').replace(/^\uFEFF/,'')):{};
  const content=require('../lib/content').normalizeContent(config.content);
  const output=renderPages(content,config.eventFlow);
  for(const [route,html] of output) {
    const folder=path.join(PUBLIC,route);
    fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'index.html'),html);
  }
  console.log('已生成 '+output.size+' 个页面。');
}
