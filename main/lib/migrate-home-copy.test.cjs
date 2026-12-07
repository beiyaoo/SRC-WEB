const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {migrateHomeCopy}=require('./migrate-home-copy.cjs');
const baseline=require('../config/site.json');
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'src-home-copy-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'site.json'),config=structuredClone(baseline);
  config.content.pages=config.content.pages.filter(page=>page.slug!=='introduction');
  for(const notice of config.content.notices)if(['rules','registration'].includes(notice.slug))Object.assign(notice,{title:'旧标题',sections:[{title:'旧分段',paragraphs:['旧正文']} ]});
  config.eventFlow=[{title:'旧指南',body:'旧说明',image:'',icon:'',loopVideo:''}];
  config.content.notices[0].image='/media/preserved-cover.png';
  config.content.pages.push({slug:'existing-page',title:'现有页面',published:true,type:'article',url:'',sections:[]});
  fs.writeFileSync(file,JSON.stringify(config));
  return {dir,file,config};
}
test('导入四个文案板块并保留比赛、冠军和自定义内容',t=>{
  const {file,config}=fixture(t);assert.equal(migrateHomeCopy(file),true);
  const saved=JSON.parse(fs.readFileSync(file));
  for(const key of Object.keys(config).filter(key=>!['content','eventFlow'].includes(key)))assert.deepEqual(saved[key],config[key],key);
  for(const key of ['games','members','filing','media','live'])assert.deepEqual(saved.content[key],config.content[key],key);
  for(const[key,value]of Object.entries(config.content.pageSettings))assert.equal(saved.content.pageSettings[key],value,'保留原页面开关 '+key);
  assert.equal(saved.content.pageSettings.openSource,true,'旧配置补齐现有开源入口的默认开关');
  assert.deepEqual(saved.content.pages.find(page=>page.slug==='existing-page'),config.content.pages[0]);
  assert.equal(saved.content.notices[0].image,'/media/preserved-cover.png');
  assert.ok(saved.content.pages.some(page=>page.slug==='introduction'));
  assert.deepEqual(saved.eventFlow.map(item=>item.url),['/pages/introduction/','/notices/rules/','/notices/registration/','/games/']);
  assert.ok(JSON.stringify(saved).includes('最终名次以决胜游戏结果为准'));
  assert.equal(fs.readFileSync(file+'.before-home-copy-v3174.bak','utf8'),JSON.stringify(config));
});
test('完成迁移后重启会保留后台修改过的文案',t=>{
  const {file}=fixture(t);migrateHomeCopy(file);
  const saved=JSON.parse(fs.readFileSync(file));saved.content.notices[0].sections[0].paragraphs[0]='后台后来修改的正文';
  saved.eventFlow[0].body='后台后来修改的指南';fs.writeFileSync(file,JSON.stringify(saved));
  const before=fs.readFileSync(file);assert.equal(migrateHomeCopy(file),false);assert.deepEqual(fs.readFileSync(file),before);
});
test('配置损坏时停止，不写入迁移成功标记',t=>{
  const {dir,file}=fixture(t);fs.writeFileSync(file,'invalid-json');
  assert.throws(()=>migrateHomeCopy(file),SyntaxError);assert.equal(fs.readFileSync(file,'utf8'),'invalid-json');
  assert.equal(fs.existsSync(path.join(dir,'.home-copy-v3174.json')),false);
});
