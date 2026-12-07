const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const format=require('./copy-format.cjs');
const {applyCopyEdits,migrateCopy,voiceUrl}=require('./copy-migration.cjs');
const {renderPages}=require('../tools/build-pages');
const {defaults}=require('./content');
test('inline emphasis and links escape user text and reject unsafe destinations',()=>{
  const html=format.inline('[**加入频道**](https://chat.xiaoheihe.cn/isa6yljd) **重点** <img src=x onerror=alert(1)>');
  assert.match(html,/<a[^>]+rel="noopener noreferrer"><strong>加入频道<\/strong><\/a>/);
  assert.match(html,/<strong>重点<\/strong>/);assert.ok(!html.includes('<img'));assert.ok(html.includes('&lt;img'));
  for(const value of ['[链接](javascript:alert)','[链接](https://name:secret@example.com/)','[链接](data:text/html,abc)'])assert.ok(!format.inline(value).includes('<a '));
  assert.match(format.paragraph('充能方式:保持10秒。'),/<strong>充能方式:<\/strong>/);
  assert.match(format.paragraph('8.对局中请使用[小黑盒语音频道](https://chat.xiaoheihe.cn/isa6yljd)进行队伍语音。'),/<a class="copy-link"/);
});
test('Chinese punctuation preserves numbers, multipliers and scoring formulas',()=>{
  assert.equal(format.punctuation('得分方式:伤害*1.25,排名324→216→144→60;时间(30秒).'),'得分方式：伤害*1.25，排名324→216→144→60；时间（30秒）。');
  assert.ok(format.punctuation('版本26.1.2。倍率1.00～2.00。').includes('26.1.2'));
});
test('copy update changes only the requested text and applies once when data is retained',()=>{
  const content=defaults();content.notices=[
    {slug:'rules',summary:'完成报名即代表你已阅读、理解并同意以下全部要求。',sections:[{title:'环境要求',paragraphs:['游戏版本必须为官方指定版本 26.1.2。','3.已加入SRC官方QQ群聊（943455560），并将群昵称改为本人MC ID。','5.对局内不要发布引战。','8.请使用小黑盒语音频道。']}]},
    {slug:'registration',sections:[{title:'报名资格',paragraphs:['比赛将持续三小时左右。','未满16周岁的参与者。']}]}];
  const config={content,champions:{saved:[{name:'Saved'}]},leagues:[{id:'saved'}],links:{qqGroup:{url:'https://qm.qq.com/q/SRC'}}};
  const result=applyCopyEdits(structuredClone(config));assert.deepEqual(result.champions,config.champions);assert.deepEqual(result.leagues,config.leagues);
  const text=JSON.stringify(result);assert.ok(text.includes('Mengxuanye')&&text.includes(voiceUrl)&&text.includes('群内不要发布')&&text.includes('**三小时左右**')&&text.includes('**未满16周岁**'));
  assert.deepEqual(applyCopyEdits(structuredClone(result)),result);
  const pages=renderPages(result.content);assert.ok(pages.get('/notices/rules/').includes('<p class="article-intro"><strong>'));
  assert.ok(!pages.get('/games/').includes('data-game-ribbon'));assert.ok(pages.get('/').includes('home-games-marquee'));
  assert.equal((pages.get('/games/').match(/class="catalog-card"/g)||[]).length,13);
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'src-copy-update-'));
  try{const file=path.join(directory,'site.json');fs.writeFileSync(file,JSON.stringify(config));assert.equal(migrateCopy(file),true);const saved=JSON.parse(fs.readFileSync(file));saved.content.notices[0].summary='Later admin edit';fs.writeFileSync(file,JSON.stringify(saved));assert.equal(migrateCopy(file),false);assert.equal(JSON.parse(fs.readFileSync(file)).content.notices[0].summary,'Later admin edit');}
  finally{assert.ok(directory.startsWith(path.join(os.tmpdir(),'src-copy-update-')));fs.rmSync(directory,{recursive:true,force:true});}
});
