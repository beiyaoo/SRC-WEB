'use strict';

const fs=require('fs');
const path=require('path');
const {escape}=require('./page-fragments');
const ROOT=path.resolve(__dirname,'..');
const PUBLIC=path.join(ROOT,'public');
const groups=[
  {title:'网页展示组件',items:[
    {name:'skin3d',project:'https://github.com/cosmic-fi/skin3d',version:'0.2.0',license:'MIT',description:'Minecraft 玩家皮肤与人物展示。',files:[{label:'版权声明与 MIT 许可全文',url:'/vendor/skin3d/LICENSE'}]},
    {name:'Three.js',project:'https://github.com/mrdoob/three.js',version:'0.156.1',license:'MIT',description:'人物展示使用的三维图形库。',files:[{label:'版权声明与 MIT 许可全文',url:'/vendor/skin3d/LICENSE-THREE'}]},
    {name:'skinview-utils',project:'https://github.com/bs-community/skinview-utils',version:'0.7.1',license:'MIT',description:'Minecraft 皮肤与披风处理工具。',files:[{label:'版权声明与 MIT 许可全文',url:'/vendor/skin3d/LICENSE-SKINVIEW-UTILS'}]},
    {name:'Magic UI',project:'https://magicui.design/',version:'Border Beam',license:'MIT',description:'为网站卡片提供边框动效，随附 React、Motion 及实际打包依赖的许可。',files:[{label:'版权声明与完整许可',url:'/vendor/magic-ui/LICENSES.txt'}]}
  ]},
  {title:'网页字体',items:[
    {name:'Fusion Pixel 缝合像素字体',project:'https://github.com/TakWolf/fusion-pixel-font',version:'2026.09.01 · 12px 等宽简体中文',license:'OFL-1.1',description:'队伍模板工坊使用的玩家名像素字体，来自用户提供的字体包。',files:[{label:'字体版权声明与 OFL 许可全文',url:'/assets/fonts/FusionPixel-OFL.txt',source:'public/team-templates/fonts/FusionPixel-OFL.txt'},{label:'Ark Pixel 原始许可',url:'/assets/fonts/FusionPixel-ArkPixel-OFL.txt',source:'public/team-templates/fonts/fusion-pixel-licenses/ark-pixel/OFL.txt'},{label:'Cubic 11 原始许可',url:'/assets/fonts/FusionPixel-Cubic11-OFL.txt',source:'public/team-templates/fonts/fusion-pixel-licenses/cubic-11/OFL.txt'},{label:'Galmuri 原始许可',url:'/assets/fonts/FusionPixel-Galmuri-LICENSE.txt',source:'public/team-templates/fonts/fusion-pixel-licenses/galmuri/LICENSE.txt'}]},
    {name:'Smiley Sans 得意黑',project:'https://github.com/atelier-anchor/smiley-sans',version:'2.0.1',license:'OFL-1.1',description:'队伍模板工坊使用的中文标题字体。',files:[{label:'字体版权声明与 OFL 许可全文',url:'/assets/fonts/SmileySans-OFL.txt',source:'public/team-templates/fonts/SmileySans-OFL.txt'}]},
    {name:'Oxanium',project:'https://github.com/sevmeyer/oxanium',version:'2.000',license:'OFL-1.1',description:'主站、Live 与报名站使用的数字和英文字体。',files:[{label:'字体版权声明与 OFL 许可全文',url:'/assets/fonts/Oxanium-OFL.txt',source:'../live/public/assets/fonts/Oxanium-OFL.txt'}]}
  ]},
  {title:'运行与构建工具',items:[
    {name:'Gitea',project:'https://github.com/go-gitea/gitea',version:'28.1.0',license:'MIT / 第三方许可',description:'开源社区使用的代码仓库与版本管理平台。',files:[{label:'Gitea 版权声明与 MIT 许可全文',url:'/licenses/gitea-license.txt',source:'../runtime/Gitea-LICENSE.txt'},{label:'源码与固定版本说明',url:'/licenses/gitea-notice.txt',source:'../runtime/Gitea-NOTICE.txt'},{label:'随附第三方组件的完整许可声明',url:'/licenses/gitea-third-party-notices.txt',source:'../runtime/Gitea-THIRD-PARTY-NOTICES.txt'}]},
    {name:'Node.js',project:'https://github.com/nodejs/node',version:'24.22.1',license:'MIT / 第三方许可',description:'项目随附的运行环境；原文包含其第三方依赖的许可。',files:[{label:'版权声明与全部许可全文',url:'/licenses/nodejs-license.txt',source:'../runtime/LICENSE'}]},
    {name:'esbuild',project:'https://github.com/evanw/esbuild',version:'0.28.2',license:'MIT / 第三方许可',description:'用于生成网站发布所用的 JavaScript 与 CSS 文件。',files:[{label:'版权声明与 MIT 许可全文',url:'/licenses/esbuild-license.txt',source:'../runtime/esbuild-LICENSE.txt'},{label:'组件来源与版本说明',url:'/licenses/esbuild-notice.txt',source:'../runtime/esbuild-NOTICE.txt'},{label:'Go 与依赖的许可、版权声明和源码来源',url:'/licenses/esbuild-third-party-notices.txt',source:'../runtime/esbuild-THIRD-PARTY-NOTICES.txt'}]},
    {name:'Caddy',project:'https://github.com/caddyserver/caddy',version:'2.11.4',license:'Apache-2.0 / 第三方许可',description:'项目随附的 HTTPS 代理工具。',files:[{label:'Apache 2.0 许可全文',url:'/licenses/caddy-license.txt',source:'../runtime/Caddy-LICENSE.txt'},{label:'Go 与 145 个依赖模块的许可及源码来源',url:'/licenses/caddy-third-party-notices.txt',source:'../runtime/Caddy-THIRD-PARTY-NOTICES.txt'}]}
  ]},
  {title:'邮件组件',items:[
    {name:'Nodemailer',project:'https://github.com/nodemailer/nodemailer',version:'10.0.11',license:'MIT-0',description:'用于赛事报名网站的邮件发送。',files:[{label:'版权声明与 MIT-0 许可全文',url:'/licenses/nodemailer-license.txt',source:'../registration/node_modules/nodemailer/LICENSE'}]}
  ]}
];
const files=groups.flatMap(group=>group.items.flatMap(item=>item.files));
const licenseAssets=new Set(files.map(file=>file.url));

function syncLicenseFiles() {
  for(const file of files.filter(file=>file.source)) {
    const source=path.resolve(ROOT,file.source),target=path.join(PUBLIC,file.url);
    if(!fs.existsSync(source)) {
      if(!fs.existsSync(target))throw Error('缺少第三方许可文件：'+file.url);
      continue;
    }
    const data=fs.readFileSync(source);
    if(fs.existsSync(target)&&data.equals(fs.readFileSync(target)))continue;
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,data);
  }
}

function renderLicenses() {
  return `<p class="licenses-intro">这里收录网站使用及项目随附的第三方组件、版权声明与许可原文。点击下方链接可前往项目源码仓库，或查看完整许可文本。</p>
  ${groups.map((group,index)=>`<section class="licenses-group" aria-labelledby="licenses-group-${index}"><div class="licenses-group-heading"><h2 id="licenses-group-${index}">${escape(group.title)}</h2><span>${group.items.length} 个组件</span></div><div class="licenses-grid">${group.items.map(item=>`<article class="license-card"><div class="license-card-heading"><h3>${escape(item.name)}${item.version?`<small>${escape(item.version)}</small>`:''}</h3><span class="license-tag">${escape(item.license)}</span></div><p>${escape(item.description)}</p><ul><li><a class="license-project-link" href="${escape(item.project)}" target="_blank" rel="noopener noreferrer"><span>项目源码仓库</span><span aria-hidden="true">↗</span></a></li>${item.files.map(file=>`<li><a href="${escape(file.url)}"><span>${escape(file.label)}</span><span aria-hidden="true">↗</span></a></li>`).join('')}</ul></article>`).join('')}</div></section>`).join('')}`;
}

module.exports={licenseAssets,renderLicenses,syncLicenseFiles};
