import {test} from 'node:test';
import assert from 'node:assert/strict';
import {teamTemplateLoginReturn} from '../lib/login-return.mjs';

const env={SRC_TMLST_PUBLIC_ORIGIN:'https://tmlst.mcsrc.cn',SRC_PLAYER_COOKIE_DOMAIN:'mcsrc.cn'};
test('template login returns only to the configured HTTPS sibling origin',()=>{
 assert.equal(teamTemplateLoginReturn({site:'tmlst',next:'/'},env),'https://tmlst.mcsrc.cn/');
 assert.equal(teamTemplateLoginReturn({site:'tmlst',next:'/team-templates/?team=blue'},env),'https://tmlst.mcsrc.cn/team-templates/?team=blue');
 for(const next of ['https://attacker.test','//attacker.test','/\\attacker.test','/\nattacker.test'])assert.throws(()=>teamTemplateLoginReturn({site:'tmlst',next},env),{status:400});
 assert.throws(()=>teamTemplateLoginReturn({site:'attacker',next:'/'},env),{status:400});
 for(const origin of ['http://tmlst.mcsrc.cn','https://mcsrc.cn.attacker.test','https://tmlst.mcsrc.cn/path','https://user:pass@tmlst.mcsrc.cn','https://tmlst.mcsrc.cn:9443'])assert.throws(()=>teamTemplateLoginReturn({site:'tmlst'}, {...env,SRC_TMLST_PUBLIC_ORIGIN:origin}),{status:503});
});
