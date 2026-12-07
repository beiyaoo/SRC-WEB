import test from 'node:test';
import assert from 'node:assert/strict';
import {renderMailCard,renderPlayerMail} from '../public/mail-status.js';

test('mail failure displays fixed reasons and actions for retries and terminal failures',()=>{
  const retry=renderMailCard({status:'pending',error:'EAUTH',attempts:1});
  assert.match(retry,/等待自动重试/);
  assert.match(retry,/SMTP 登录失败/);
  assert.match(retry,/SMTP 授权码/);
  assert.match(retry,/已尝试 1 次/);
  const failed=renderMailCard({status:'failed',error:'ECONNREFUSED',attempts:3});
  assert.match(failed,/SMTP 连接被拒绝/);
  assert.match(failed,/自动重试已停止/);
  assert.match(failed,/「重试邮件」/);
  assert.equal(renderMailCard({status:'pending',error:'',attempts:0}),'');
  assert.equal(renderMailCard({status:'sent',error:'EAUTH',attempts:1}),'');
});

test('player mail details escape retry IDs and never echo unrecognized provider errors',()=>{
  const html=renderPlayerMail({id:'" onmouseover="alert(1)',mail:{status:'failed',error:'PRIVATE smtp reply password=secret',attempts:3}});
  assert.match(html,/&quot; onmouseover=&quot;alert/);
  assert.doesNotMatch(html,/data-retry=""|PRIVATE|password=secret/);
  assert.match(html,/当前没有可确认的更具体原因/);
  assert.equal(renderPlayerMail({id:'sent',mail:{status:'sent'}}),'');
});
