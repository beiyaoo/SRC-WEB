'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const defaults={icpNumber:'',icpUrl:'https://beian.miit.gov.cn/',policeNumber:'',policeUrl:''};
function safeUrl(value){
  if(typeof value!=='string'||value.length>500||/[\s\\\u0000-\u001f\u007f]/.test(value))return false;
  try{const url=new URL(value);return url.protocol==='https:'&&!!url.hostname&&!url.username&&!url.password;}catch{return false;}
}
function normalize(value){
  const source=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const text=key=>typeof source[key]==='string'?source[key].replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,80):'';
  const url=key=>typeof source[key]==='string'&&safeUrl(source[key].trim())?source[key].trim():'';
  return {icpNumber:text('icpNumber'),icpUrl:url('icpUrl')||defaults.icpUrl,policeNumber:text('policeNumber'),policeUrl:url('policeUrl')};
}
function validate(value){
  if(value==null)return normalize();
  if(typeof value!=='object'||Array.isArray(value))throw Error('备案信息格式不正确');
  for(const [key,label] of [['icpNumber','ICP 备案号'],['policeNumber','公安备案号']]){
    if(value[key]!==undefined&&(typeof value[key]!=='string'||value[key].length>80||/[\u0000-\u001f\u007f]/.test(value[key])))throw Error(label+'请填写不超过 80 字的文字');
  }
  for(const [key,label] of [['icpUrl','ICP 备案查询链接'],['policeUrl','公安备案查询链接']]){
    if(value[key]!==undefined&&(typeof value[key]!=='string'||value[key].length>500||(value[key].trim()&&!safeUrl(value[key].trim()))))throw Error(label+'请填写不含账号密码的完整 HTTPS 地址（最多 500 字），或留空');
  }
  return normalize(value);
}
async function read(){
  const file=process.env.SRC_MAIN_CONFIG_FILE||(require('node:fs').existsSync(path.resolve(__dirname,'../../data/storage-layout.json'))?path.resolve(__dirname,'../../data/main/config/site.json'):path.resolve(__dirname,'../../main/config/site.json'));
  try{return normalize(JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,'')).content?.filing);}
  catch(error){if(error.code==='ENOENT')return normalize();throw error;}
}
function render(value){
  const filing=normalize(value),escape=text=>String(text).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const items=[['icpNumber','icpUrl'],['policeNumber','policeUrl']].filter(([number])=>filing[number]).map(([number,url])=>filing[url]?'<a href="'+escape(filing[url])+'" target="_blank" rel="noopener noreferrer">'+escape(filing[number])+'</a>':'<span>'+escape(filing[number])+'</span>');
  return '<nav class="src-site-filing" data-site-filing aria-label="网站备案信息"'+(items.length?'':' hidden')+'>'+items.join('')+'</nav>';
}
module.exports={normalize,validate,read,render};
