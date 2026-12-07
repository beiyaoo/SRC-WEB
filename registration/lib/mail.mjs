import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { HttpError } from './validation.mjs';
import { mailFailureCode, mailFailureInfo } from '../public/mail-failures.js';

export function createMailer(dataDir, transportFactory=nodemailer.createTransport) {
  const file=path.join(dataDir,'smtp.json');
  const defaults={host:'smtp.qq.com',port:465,secure:true,user:'710412233@qq.com',from:'710412233@qq.com',password:'',publicUrl:process.env.SRC_REGISTRATION_PUBLIC_URL || 'https://signup.mcsrc.cn'};
  const read=()=>({...defaults,...(fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{})});
  const view=()=>{const {password,...value}=read();return {...value,passwordSet:!!password};};
  function save(input){
    const old=read(), c={...old};
    for(const key of ['host','port','secure','user','from','publicUrl'])if(input[key]!==undefined)c[key]=input[key];
    if(input.password)c.password=input.password;
    if(typeof c.host!=='string'||!/^[-a-z0-9.]+$/i.test(c.host)||!Number.isInteger(c.port)||c.port<1||c.port>65535||typeof c.secure!=='boolean')throw new HttpError(400,'SMTP 主机、端口或加密设置不正确');
    if(!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(c.from)||typeof c.user!=='string'||/[\r\n]/.test(c.user)||c.user.length>254||typeof c.password!=='string'||c.password.length>1000)throw new HttpError(400,'发件邮箱或授权码格式不正确');
    try {const u=new URL(c.publicUrl);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error();c.publicUrl=u.origin;}catch{throw new HttpError(400,'请填写报名网站完整公网地址，例如 https://signup.mcsrc.cn');}
    fs.writeFileSync(file+'.tmp',JSON.stringify(c,null,2),{mode:0o600});fs.renameSync(file+'.tmp',file);return view();
  }
  function ready(){const c=read();if(!c.password)throw Object.assign(new HttpError(400,'请先在邮件设置中保存 SMTP 授权码'),{code:'SMTP_NOT_CONFIGURED'});return c;}
  async function deliver(message){
    const c=ready();let transport;
    try {transport=transportFactory({host:c.host,port:c.port,secure:c.secure,requireTLS:!c.secure,auth:{user:c.user,pass:c.password},connectionTimeout:12000,greetingTimeout:12000,socketTimeout:20000,disableFileAccess:true,disableUrlAccess:true});const info=await transport.sendMail({from:{name:'SRC 联赛',address:c.from},...message});if(!info.accepted?.length)throw Object.assign(new Error('EMAIL_REJECTED'),{code:'EMAIL_REJECTED'});return info;}
    catch(error){const info=mailFailureInfo(mailFailureCode(error));throw Object.assign(new Error(info.reason+' '+info.action),{code:info.code});}
    finally{try{transport?.close();}catch{}}
  }
  async function test(to){if(!/^[A-Za-z0-9._+-]{1,64}@qq\.com$/i.test(to||''))throw new HttpError(400,'测试收件人需为 QQ 邮箱');await deliver({to,subject:'SRC邮件设置测试',text:'这是一封 SRC 报名站测试邮件。收到此邮件表示 SMTP 发信设置可用。'});return {ok:true};}
  return {view,save,ready,deliver,test};
}
