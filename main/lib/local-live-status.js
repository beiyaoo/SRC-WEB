'use strict';
const {frameAllowed}=require('./embed-status');

 
 
function createLocalLiveStatus(env=process.env, request=fetch) {
  const port=Number(env.SRC_LOCAL_LIVE_PORT), origin=env.SRC_LOCAL_LIVE_ORIGIN, main=env.SRC_LOCAL_MAIN_ORIGIN;
  return async function status(settings,parent,fallback) {
    if(!origin||!main||!Number.isInteger(port)||port<1024||port>65535)return fallback();
    if(!settings||settings.disabled||settings.published===false)return {available:false};
    if(settings.url!==origin+'/')return fallback();
    if(parent!==main)return {available:false};
    try {
      const response=await request(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(2000),redirect:'error'});
      const allowed=response.ok&&frameAllowed(Object.fromEntries(response.headers),origin,parent);
      await response.body?.cancel();
      return allowed?{available:true,url:origin+'/'}:{available:false};
    }catch{return {available:false};}
  };
}
module.exports={createLocalLiveStatus};
