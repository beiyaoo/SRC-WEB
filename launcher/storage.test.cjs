const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {initializeStorage,storagePaths,settingsFile,markStorageReady}=require('./storage.cjs');
function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'src-storage-'));
  const put=(file,value)=>{const target=path.join(root,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,value);};
  put('settings.json',JSON.stringify({ports:{main:5173,live:8787,registration:5175,launcher:8790}}));
  put('main/config/site.json',JSON.stringify({content:{champion:{seasons:[{name:'保存的届次'}]},filing:{icpNumber:'备案信息'}}}));
  put('main/data/media/cover.png',Buffer.from([1,2,3,4]));
  put('main/data/skins/skin.png',Buffer.from([5,6,7]));
  put('管理员密码.txt','main=private-fixture-password\n');
  for(const site of ['main','live','registration'])put(site+'/.env','PRIVATE_FIXTURE_KEY=preserved-value\n');
  put('registration/data/smtp.json','{"host":"mail.example.com","password":"fixture-only"}');
  put('https/data/certificate.pem','fixture-certificate');
  put('logs/main.log','fixture-log');
  for(const [site,name]of [['live','live.sqlite'],['registration','registration.sqlite']]){
    const file=path.join(root,site,'data',name);fs.mkdirSync(path.dirname(file),{recursive:true});
    const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL;CREATE TABLE saved(value TEXT);');db.prepare('INSERT INTO saved VALUES(?)').run(site+'-saved-record');db.close();
  }
  return {root,put};
}
test('迁移保存冠军配置、数据库、文件、密钥、邮件与证书',()=>{
  const {root}=fixture(),paths=storagePaths(root);
  assert.equal(settingsFile(root),path.join(root,'settings.json'));
  const result=initializeStorage(root);assert.equal(result.migrated,true);assert.ok(result.copied>=12);
  for(const [source,target]of [['settings.json','settings.json'],['main/config/site.json','main/config/site.json'],['main/data/media/cover.png','main/data/media/cover.png'],['main/data/skins/skin.png','main/data/skins/skin.png'],['管理员密码.txt','管理员密码.txt'],['live/.env','live/.env'],['registration/data/smtp.json','registration/smtp.json'],['https/data/certificate.pem','https/certificates/certificate.pem']])assert.deepEqual(fs.readFileSync(path.join(root,source)),fs.readFileSync(path.join(paths.directory,target)));
  for(const site of ['live','registration']){
    const db=new DatabaseSync(path.join(paths[site],site+'.sqlite'),{readOnly:true});
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.equal(db.prepare('SELECT value FROM saved').get().value,site+'-saved-record');db.close();
  }
  assert.equal(settingsFile(root),paths.settings);markStorageReady(root);assert.equal(initializeStorage(root).migrated,false);
});
test('替换旧代码与旧配置不会覆盖保留的数据文件夹',()=>{
  const {root,put}=fixture(),paths=storagePaths(root);initializeStorage(root);markStorageReady(root);
  const saved=fs.readFileSync(path.join(paths.main,'config/site.json'));
  put('main/config/site.json','{"content":{"champion":{"seasons":[]}}}');put('settings.json','{"ports":{}}');put('live/.env','PRIVATE_FIXTURE_KEY=replaced-old-copy');
  assert.equal(initializeStorage(root).migrated,false);assert.deepEqual(fs.readFileSync(path.join(paths.main,'config/site.json')),saved);assert.match(fs.readFileSync(path.join(paths.live,'.env'),'utf8'),/preserved-value/);
});
test('初始化中断后可继续，已有目标文件保持原值',()=>{
  const {root,put}=fixture();put('data/main/config/site.json','{"content":{"champion":{"seasons":["目标记录"]}}}');
  put('data/settings.json','{"ports":{"main":6001}}');put('data/live/.env','PRIVATE_FIXTURE_KEY=target-key');
  initializeStorage(root);assert.equal(JSON.parse(fs.readFileSync(settingsFile(root))).ports.main,6001);assert.match(fs.readFileSync(path.join(root,'data/main/config/site.json'),'utf8'),/目标记录/);assert.match(fs.readFileSync(path.join(root,'data/live/.env'),'utf8'),/target-key/);
});
test('保留目录缺失数据库时停止，避免创建空账号库',()=>{
  const {root}=fixture();initializeStorage(root);markStorageReady(root);fs.unlinkSync(path.join(root,'data/registration/registration.sqlite'));
  assert.throws(()=>initializeStorage(root),/保留的数据文件缺失/);
});
test('损坏的配置不会标记迁移成功',()=>{
  const {root,put}=fixture();put('main/config/site.json','broken-json');assert.throws(()=>initializeStorage(root),SyntaxError);assert.equal(fs.existsSync(path.join(root,'data/storage-layout.json')),false);assert.equal(fs.readFileSync(path.join(root,'main/config/site.json'),'utf8'),'broken-json');
});
test('目录链接和越界的保留清单会被拒绝',()=>{
  const {root}=fixture(),external=fs.mkdtempSync(path.join(os.tmpdir(),'src-storage-other-'));
  fs.symlinkSync(external,path.join(root,'data'),'junction');assert.throws(()=>initializeStorage(root),/符号链接/);
  const second=fixture();initializeStorage(second.root);const marker=path.join(second.root,'data/storage-layout.json'),value=JSON.parse(fs.readFileSync(marker));value.required=['../settings.json'];fs.writeFileSync(marker,JSON.stringify(value));assert.throws(()=>initializeStorage(second.root),/项目目录内/);
});
