'use strict';
const {escape}=require('./page-fragments');
function safeUrl(value){
  try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password&&!/[\s\\]/.test(value)?u.href:null;}catch{return null;}
}
function boldText(value){
  return String(value).split(/(\*\*[^*\n]+\*\*)/g).map(part=>part.startsWith('**')&&part.endsWith('**')?'<strong>'+escape(part.slice(2,-2))+'</strong>':escape(part)).join('');
}
function inline(value){
  const text=String(value),pattern=/\[([^\]\n]+)\]\(([^\s)]+)\)/g;let out='',start=0;
  for(const match of text.matchAll(pattern)){
    out+=boldText(text.slice(start,match.index));const url=safeUrl(match[2]);
    out+=url?`<a class="copy-link" href="${escape(url)}" target="_blank" rel="noopener noreferrer">${boldText(match[1])}</a>`:boldText(match[0]);
    start=match.index+match[0].length;
  }
  return out+boldText(text.slice(start));
}
function paragraph(value,emphasizeLead=false){
  const text=String(value),colon=text.search(/[：:]/);
  if(colon>0&&colon<24&&!/[\[*]/.test(text.slice(0,colon))&&!/https?$/i.test(text.slice(0,colon)))return '<strong>'+inline(text.slice(0,colon+1))+'</strong>'+inline(text.slice(colon+1));
  if(emphasizeLead&&!text.startsWith('**')){
    const end=text.search(/[，。；]/);
    if(end>1&&end<20)return '<strong>'+inline(text.slice(0,end))+'</strong>'+inline(text.slice(end));
  }
  return inline(text);
}
function punctuation(value){
  return String(value).replace(/\u00a0/g,' ').replace(/[,:;!?()]/g,c=>({',':'，',':':'：',';':'；','!':'！','?':'？','(':'（',')':'）'}[c])).replace(/(^|\n)(\d+)\.(?=\s*[^\d])/g,'$1$2．').replace(/(?<!\d)\.|\.(?!\d)/g,'。').replace(/ +([，：；。])/g,'$1');
}
module.exports={inline,paragraph,punctuation,safeUrl};
