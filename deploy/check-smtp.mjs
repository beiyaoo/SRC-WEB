import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

const knownCodes=new Set(['EAUTH','ENOAUTH','EOAUTH2','EDNS','ENOTFOUND','EAI_AGAIN','ETIMEOUT','ETIMEDOUT','ECONNECTION','ECONNREFUSED','ECONNRESET','ENETUNREACH','EHOSTUNREACH','EACCES','EPERM','ESOCKET','ETLS','EPROTOCOL','ESERVICE','EENVELOPE','EMESSAGE','ECONFIG','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION','ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE']);
const commands=new Set(['CONN','EHLO','HELO','AUTH','AUTH LOGIN','AUTH PLAIN','AUTH CRAM-MD5','AUTH XOAUTH2','STARTTLS','MAIL FROM','RCPT TO','DATA']);

// SMTP errors may include credentials or mail content. Only fixed codes leave this script.
export function safeFailure(error){
  const code=knownCodes.has(error?.code)?error.code:'UNKNOWN';
  const cause=knownCodes.has(error?.cause?.code)?error.cause.code:undefined;
  const command=commands.has(error?.command)?error.command:undefined;
  const responseCode=Number.isInteger(error?.responseCode)&&error.responseCode>=400&&error.responseCode<=599?error.responseCode:undefined;
  const network=[code,cause].find(value=>['ETIMEOUT','ETIMEDOUT','ECONNECTION','ECONNREFUSED','ECONNRESET','ENETUNREACH','EHOSTUNREACH','EACCES','EPERM'].includes(value));
  const dns=[code,cause].some(value=>['EDNS','ENOTFOUND','EAI_AGAIN'].includes(value));
  const tls=[code,cause].some(value=>value&&(value==='ETLS'||value.startsWith('ERR_TLS_')||value.startsWith('ERR_SSL_')||value.includes('CERT')||value.includes('ISSUER')||value.includes('SIGNATURE')));
  const hint=code==='EAUTH'||responseCode===535?'邮箱服务器拒绝认证；检查 SMTP 服务是否开启、授权码是否仍有效，以及登录邮箱是否对应。':dns?'无法解析 SMTP 域名；检查服务器和容器的 DNS。':tls?'TLS 握手或证书校验失败；检查端口与加密方式、系统时间和证书信任。请保留证书校验。':network?'连接失败或超时；检查 SMTP 主机、端口、服务器出站规则和邮件服务商限制。':code==='ESOCKET'?'连接或 TLS 阶段失败；检查加密方式、系统时间和出站连接。':'仅凭当前错误代码还不能确定原因；请分享本脚本输出。';
  return {ok:false,code,...(cause?{cause}:{}),...(command?{command}:{}),...(responseCode?{responseCode}:{}),hint};
}

export async function diagnoseSmtp(projectRoot,{loadTransport,write=message=>console.log(JSON.stringify(message))}={}){
  const root=path.resolve(projectRoot),file=path.join(root,'data','registration','smtp.json');
  let settings;
  try{
    if(fs.statSync(file).size>65536)throw Error();
    settings={host:'smtp.qq.com',port:465,secure:true,user:'710412233@qq.com',from:'710412233@qq.com',password:'',...JSON.parse(fs.readFileSync(file,'utf8'))};
  }catch{write({ok:false,code:'CONFIG_UNAVAILABLE',hint:'无法读取 data/registration/smtp.json；请在正确的项目目录和网站容器中运行。'});return 1;}
  if(typeof settings.host!=='string'||!/^[-a-z0-9.]+$/i.test(settings.host)||!Number.isInteger(settings.port)||settings.port<1||settings.port>65535||typeof settings.secure!=='boolean'||typeof settings.user!=='string'||typeof settings.from!=='string'||typeof settings.password!=='string'){
    write({ok:false,code:'CONFIG_INVALID',hint:'邮件配置格式不正确，请通过报名后台重新保存。'});return 1;
  }
  write({check:'SMTP_CONFIG',host:settings.host,port:settings.port,encryption:settings.secure?'TLS':'STARTTLS_REQUIRED',accountSet:!!settings.user,authorizationCodeSet:!!settings.password,authorizationCodeHasOuterWhitespace:settings.password!==settings.password.trim(),senderMatchesLogin:settings.from.toLowerCase()===settings.user.toLowerCase()});
  if(!settings.password||!settings.user){write({ok:false,code:'AUTH_NOT_CONFIGURED',hint:'后台尚未保存 SMTP 登录邮箱或授权码。'});return 1;}
  if(settings.port===465&&!settings.secure){write({ok:false,code:'TLS_MODE_MISMATCH',hint:'465 端口请在后台勾选直接 TLS 加密并保存。'});return 1;}
  let transport;
  try{
    const nodemailer=loadTransport?await loadTransport():createRequire(path.join(root,'registration','package.json'))('nodemailer');
    transport=nodemailer.createTransport({host:settings.host,port:settings.port,secure:settings.secure,requireTLS:!settings.secure,auth:{user:settings.user,pass:settings.password},connectionTimeout:12000,greetingTimeout:12000,socketTimeout:20000,disableFileAccess:true,disableUrlAccess:true,logger:false,debug:false});
  }catch{write({ok:false,code:'TRANSPORT_UNAVAILABLE',hint:'无法加载邮件组件，请在运行网站的 websites 容器中执行检查。'});return 1;}
  try{
    await transport.verify();
    write({ok:true,code:'SMTP_VERIFY_OK',hint:'SMTP 连接、TLS 和认证通过；未发送邮件。此检查不验证发件地址、收件人或邮件内容是否会被接收。'});return 0;
  }catch(error){write(safeFailure(error));return 1;}
  finally{try{transport.close();}catch{}}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{process.exitCode=await diagnoseSmtp(process.argv[2]||path.resolve(import.meta.dirname,'..'));}
  catch{console.log(JSON.stringify({ok:false,code:'DIAGNOSTIC_FAILED',hint:'诊断未完成，请确认 Node.js 版本和项目路径。'}));process.exitCode=1;}
}
