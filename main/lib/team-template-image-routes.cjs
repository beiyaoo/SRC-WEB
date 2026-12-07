'use strict';

function createTeamTemplateImageRoutes({store, authorized, sendJson}) {
  return async function handle(req,res,url) {
    const file=url.pathname==='/api/internal/site-team-template-images/file';
    if(!file && url.pathname!=='/api/internal/site-team-template-images')return false;
    res.setHeader('Cache-Control','private, no-store');
    if(!authorized(req)){sendJson(res,403,{ok:false,message:'无权访问'});return true;}
    if(req.method!=='GET'){res.setHeader('Allow','GET');sendJson(res,405,{ok:false,message:'请使用 GET 请求'});return true;}
    try{
      const params=url.searchParams, keys=[...params.keys()];
      const allowed=['sourceId','kind','teamId',...(file?['sha256']:[])];
      if(keys.some(key=>!allowed.includes(key)||params.getAll(key).length!==1)||!params.has('sourceId')||!params.has('kind')||
        (params.get('kind')==='team'?!params.has('teamId'):params.has('teamId'))||
        (file&&!/^[a-f0-9]{64}$/.test(params.get('sha256')||''))) {
        sendJson(res,400,{ok:false,message:'图片来源或类型参数不正确'});return true;
      }
      const result=store.read({sourceId:params.get('sourceId'),kind:params.get('kind'),...(params.has('teamId')?{teamId:params.get('teamId')}:{} )});
      if(file){
        if(result.sha256!==params.get('sha256')){sendJson(res,409,{ok:false,message:'工坊图片已更新，请重新核对后再发布'});return true;}
        res.writeHead(200,{'Content-Type':'image/png','Content-Length':result.bytes.length,'X-Content-Type-Options':'nosniff'});res.end(result.bytes);
      }else{
        const {bytes,...metadata}=result;sendJson(res,200,{ok:true,...metadata});
      }
    }catch(error){
      const status=[400,404,409,413].includes(error.statusCode)?error.statusCode:503;
      sendJson(res,status,{ok:false,message:status===404?'工坊尚未保存该图片，请先在 tmlst 保存为机器人用图':status===400?'图片来源或类型参数不正确':'工坊图片暂时无法读取，请核对并重新保存'});
    }
    return true;
  };
}
module.exports={createTeamTemplateImageRoutes};
