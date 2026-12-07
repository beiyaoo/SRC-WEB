const test=require('node:test');
const assert=require('node:assert/strict');
const {defaults,normalizeContent,sanitizeContent}=require('./content');
const {renderPages}=require('../tools/build-pages');

test('legacy configuration keeps the source entrance and a saved closed state stays closed',()=>{
  const content=defaults();delete content.pageSettings.openSource;
  assert.equal(normalizeContent(content).pageSettings.openSource,true);
  assert.equal(sanitizeContent(content).content.pageSettings.openSource,true);
  content.pageSettings.openSource=false;
  const clean=sanitizeContent(content);assert.ok(!clean.error);assert.equal(clean.content.pageSettings.openSource,false);
  assert.equal(normalizeContent(clean.content).pageSettings.openSource,false);
  const tag=html=>html.match(/<a\b[^>]*id="btn-open-source"[^>]*>/)[0];
  assert.match(tag(renderPages(clean.content).get('/')),/\bhidden/);
  clean.content.pageSettings.openSource=true;assert.ok(!/\bhidden/.test(tag(renderPages(clean.content).get('/'))));
});
