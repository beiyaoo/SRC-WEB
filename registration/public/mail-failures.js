// Fixed descriptions only. Provider replies, addresses and credentials never enter UI errors.
const descriptions={
  EAUTH:['SMTP 登录失败','邮箱服务拒绝了发件账号的登录。','检查发件邮箱、SMTP 授权码及邮箱的 SMTP 服务开关；授权码通常不同于邮箱登录密码。'],
  ENOAUTH:['缺少发件认证','发件服务器要求登录认证。','在邮件设置中补齐发件账号和 SMTP 授权码。'],
  EOAUTH2:['发件认证失败','发件邮箱的认证已失效。','重新核对邮箱认证方式和授权信息。'],
  SMTP_NOT_CONFIGURED:['尚未配置发件服务','未保存有效的 SMTP 授权码，邮件没有发出。','到「邮件设置」填写并保存 SMTP 授权码，再重试。'],
  EDNS:['发件服务器解析失败','无法解析 SMTP 服务器地址。','检查 SMTP 主机名和服务器的 DNS 网络。'],
  ENOTFOUND:['发件服务器解析失败','找不到配置的 SMTP 服务器地址。','核对 SMTP 主机名，检查 DNS 是否可用。'],
  EAI_AGAIN:['DNS 暂时不可用','SMTP 服务器地址暂时无法解析。','稍后重试；持续失败时检查服务器 DNS 设置。'],
  ETIMEDOUT:['连接或发送超时','连接发件服务器或等待其响应超时。','检查服务器出站网络、SMTP 端口和防火墙，稍后重试。'],
  ETIMEOUT:['连接或发送超时','发件服务器未在规定时间内响应。','检查服务器出站网络、SMTP 端口和防火墙，稍后重试。'],
  ECONNREFUSED:['SMTP 连接被拒绝','发件服务器拒绝了网络连接。','核对 SMTP 主机、端口和加密方式，并检查出站端口限制。'],
  ECONNRESET:['SMTP 连接中断','连接在发送完成前被重置。','稍后重试，并核对网络稳定性和 SMTP 加密方式。'],
  ENETUNREACH:['无法连接发件网络','服务器无法访问 SMTP 所在网络。','检查服务器路由、出站网络和防火墙。'],
  EHOSTUNREACH:['无法连接发件服务器','网络无法到达 SMTP 服务器。','检查 SMTP 地址、服务器网络和防火墙。'],
  EACCES:['发件连接被系统阻止','系统或网络策略禁止访问 SMTP 端口。','检查服务器防火墙、安全组和 SMTP 出站端口权限。'],
  EPERM:['发件连接被系统阻止','系统拒绝了发件连接操作。','检查服务器安全策略和出站端口权限。'],
  ETLS:['SMTP 加密连接失败','未能建立安全的 SMTP 连接。','核对端口与加密方式：465 使用直接 TLS，587 通常使用 STARTTLS。'],
  TLS_MODE_MISMATCH:['端口与加密方式不匹配','SMTP 端口与所选加密模式可能不一致。','核对邮件设置；465 应开启直接 TLS，587 按服务商要求使用 STARTTLS。'],
  SMTP_TLS_CERTIFICATE:['SMTP 证书校验失败','发件服务器的 TLS 证书未通过验证。','检查服务器时间、SMTP 主机名和服务商证书；不要关闭证书验证。'],
  ESOCKET:['SMTP 连接失败','与发件服务器的网络或加密连接失败。','核对主机、端口及加密方式，检查网络后重试。'],
  ECONNECTION:['SMTP 连接失败','无法建立或保持与发件服务器的连接。','核对主机、端口及加密方式，检查网络后重试。'],
  EPROTOCOL:['SMTP 协议异常','发件服务器没有返回预期的 SMTP 响应。','核对 SMTP 主机、端口和加密方式。'],
  ESERVICE:['发件服务暂不可用','邮箱服务当前无法处理发送请求。','稍后重试，并检查邮箱服务状态和发送额度。'],
  EENVELOPE:['发件人或收件人被拒绝','邮箱服务拒绝了发件人或收件人地址。','核对发件邮箱与收件邮箱是否有效、是否允许收信；修正后重试。'],
  EMAIL_REJECTED:['收件地址未被接受','邮箱服务器没有接受这封邮件的收件地址。','核对该玩家的联系邮箱及邮箱服务限制，修正后重试。'],
  EMESSAGE:['邮件内容被拒绝','邮箱服务未接受邮件内容。','检查邮箱发送限制、内容规则和账号状态后重试。'],
  ECONFIG:['发件配置不正确','SMTP 配置无法用于发送邮件。','核对发件账号、主机、端口和加密方式并重新保存。'],
  SMTP_TEMPORARY:['邮箱服务暂时拒绝发送','邮箱服务暂不可用或暂时限制了本次发送。','稍后重试，并检查邮箱服务商的发送额度与限制。'],
  SMTP_PROVIDER_REJECTED:['邮箱服务拒绝发送','邮箱服务未接受本次发送请求。','检查发件账号状态、发送额度与收件地址，必要时联系邮箱服务商。'],
  SMTP_SEND_FAILED:['邮件发送失败','发送未成功，当前没有可确认的更具体原因。','检查邮件设置与服务器网络，修正后点击重试；不要向他人提供授权码。'],
};
export function mailFailureInfo(value){
  const code=typeof value==='string'&&Object.hasOwn(descriptions,value)?value:'SMTP_SEND_FAILED';
  const [title,reason,action]=descriptions[code];
  return {code,title,reason,action};
}
export function mailFailureCode(error){
  const code=typeof error?.code==='string'?error.code:'';
  const cause=typeof error?.cause?.code==='string'?error.cause.code:'';
  if(['ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_UNKNOWN_PROTOCOL'].includes(code)||['ERR_SSL_WRONG_VERSION_NUMBER','ERR_SSL_UNKNOWN_PROTOCOL'].includes(cause))return 'TLS_MODE_MISMATCH';
  const certificates=['CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'];
  if(certificates.includes(code)||certificates.includes(cause))return 'SMTP_TLS_CERTIFICATE';
  if(['EAUTH','ENOAUTH','EOAUTH2'].includes(code)||error?.responseCode===535)return ['ENOAUTH','EOAUTH2'].includes(code)?code:'EAUTH';
  if(['ESOCKET','ECONNECTION'].includes(code)&&Object.hasOwn(descriptions,cause))return cause;
  if([421,450,451,452,454].includes(error?.responseCode))return 'SMTP_TEMPORARY';
  if(Object.hasOwn(descriptions,code))return code;
  if(Number.isInteger(error?.responseCode)&&error.responseCode>=500&&error.responseCode<=599)return 'SMTP_PROVIDER_REJECTED';
  return 'SMTP_SEND_FAILED';
}
