import {$,esc,api,toast,statusLabels,pretty} from './shared.js';
import {comparisonValue} from './comparison-data.js';
const views=new Map();
function answerCell(row,column){
  const value=comparisonValue(row,column),text=value==null||value===''||Array.isArray(value)&&!value.length?'—':pretty(value);
  return text.length>32||text.split('\n').length>2?`<details class="comparison-long-answer"><summary><span>${esc(text)}</span><small>展开完整答案</small></summary><div>${esc(text)}</div></details>`:esc(text);
}

export function mountComparison(root,{roundId,title,events=[],onDetail,avatarMarkup,wireAvatars}){
  let search='',status='',event='',page=1,pageSize=50,sort='createdAt',direction='desc',columns=[],selected=null,data=null,generation=0,timer,scrollObserver;
  const saved=views.get(roundId);if(saved){({search,status,event,page,pageSize,sort,direction}=saved);selected=saved.selected?new Set(saved.selected):null;}
  function persist(){views.set(roundId,{search,status,event,page,pageSize,sort,direction,selected:selected?[...selected]:null});}
  function params(){return new URLSearchParams({round:roundId,search,status,event,page,pageSize,sort,direction});}
  root.innerHTML=`<section class="workspace-panel comparison-panel"><div class="toolbar"><div class="toolbar-left"><div><h2>报名答案对比表</h2><p class="comparison-hint">一行一位玩家，一列一道题。点击列标题排序；向右滑动查看所有答案。</p></div><div class="button-row"><button class="button subtle small" id="refresh-list">刷新</button><button class="button primary small" id="export" disabled>导出当前列 CSV ↓</button><button class="button subtle small" id="export-all" disabled>导出全部列 ↓</button></div></div><div class="filters"><input class="input search-input" id="search" type="search" aria-label="搜索 MC 账号" placeholder="搜索 MC 账号…"><select class="input filter-select" id="status-filter" aria-label="筛选审核状态"><option value="">全部审核状态</option>${Object.entries(statusLabels).map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select>${events.length?`<select class="input filter-select" id="event-filter" aria-label="筛选报名场次"><option value="">全部场次</option>${events.map(e=>`<option>${esc(e)}</option>`).join('')}</select>`:''}<label class="comparison-page-size">每页 <select class="input" id="page-size"><option>15</option><option selected>50</option><option>100</option></select> 人</label></div></div><details class="comparison-columns"><summary>选择对比列 <span id="column-count"></span></summary><div class="button-row"><button class="button subtle small" data-columns="all">显示全部</button><button class="button subtle small" data-columns="skills">分队常用列</button></div><div id="column-options"></div></details><p class="comparison-export-note">导出包含当前筛选下的所有玩家（不限当前页），按当前排序排列，可用 Excel / WPS 打开。— 表示没有答案记录；历史题保留原答案。</p><div id="submission-list"><div class="loading-inline">正在加载报名记录…</div></div></section>`;
  function visible(){return columns.filter(c=>c.id==='player'||selected.has(c.id));}
  function renderColumns(){
    persist();
    $('#column-count',root).textContent=`${visible().length} / ${columns.length}`;
    $('#column-options',root).innerHTML=columns.map(c=>`<label class="check-label"><input type="checkbox" data-column="${esc(c.id)}" ${selected.has(c.id)||c.id==='player'?'checked':''} ${c.id==='player'?'disabled':''}><span>${esc(c.title)}${c.historical?'（历史题）':''}</span></label>`).join('');
  }
  function renderTable(){
    const chosen=visible(),previousScroll=$('.comparison-scroll',root),left=previousScroll?.scrollLeft||0;
    scrollObserver?.disconnect();
    $('#submission-list',root).innerHTML=`<div class="comparison-scroll-tools"><span>左右拖动滚动条查看全部列，长答案可展开</span><div class="button-row"><button class="text-button" type="button" data-scroll-direction="-1" aria-label="向左查看答案列">←</button><button class="text-button" type="button" data-scroll-direction="1" aria-label="向右查看答案列">→</button></div></div><div class="comparison-x-scroll" tabindex="0" aria-label="答案列横向滚动条"><div></div></div><div class="comparison-scroll" tabindex="0" aria-label="报名答案对比表，可横向滚动"><table class="comparison-table"><thead><tr>${chosen.map(c=>`<th scope="col" data-column-id="${esc(c.id)}" data-column-type="${esc(c.type||'text')}" aria-sort="${sort===c.id?(direction==='asc'?'ascending':'descending'):'none'}"><button type="button" data-sort="${esc(c.id)}" title="${esc(c.title)}；按此列${sort===c.id&&direction==='asc'?'降序':'升序'}排列"><span class="comparison-column-title">${esc(c.title)}</span><span class="comparison-sort-icon" aria-hidden="true">${sort===c.id?(direction==='asc'?'↑':'↓'):'↕'}</span>${c.historical?'<small>历史题</small>':''}</button></th>`).join('')}<th scope="col">操作</th></tr></thead><tbody>${data.items.map(row=>`<tr data-comparison-player="${esc(row.player)}">${chosen.map(c=>`<td data-column-id="${esc(c.id)}" data-column-type="${esc(c.type||'text')}">${c.id==='player'?`<span class="player-cell">${avatarMarkup(row.player)}<strong>${esc(row.player)}</strong></span>${row.isDebug?'<span class="badge debug">Debug</span>':''}`:answerCell(row,c)}</td>`).join('')}<td><button class="text-button" data-detail="${esc(row.id)}">查看 / 修改</button></td></tr>`).join('')||`<tr><td colspan="${chosen.length+1}" class="comparison-empty">${search||status||event?'没有符合筛选条件的报名。':'本届还没有报名记录。'}</td></tr>`}</tbody></table></div><div class="pagination"><span>共 ${data.total} 份报名 · 第 ${data.page} / ${data.pages} 页</span><div class="button-row"><button class="button subtle small" id="previous-page" ${data.page<=1?'disabled':''}>← 上一页</button><button class="button subtle small" id="next-page" ${data.page>=data.pages?'disabled':''}>下一页 →</button></div></div>`;
    const scroll=$('.comparison-scroll',root),bar=$('.comparison-x-scroll',root),tools=$('.comparison-scroll-tools',root);
    let tableObserver;
    function updateScroll(){
      if(!root.isConnected||!scroll.isConnected){tableObserver?.disconnect();return;}
      const maximum=scroll.scrollWidth-scroll.clientWidth,overflow=maximum>1;
      bar.hidden=tools.hidden=!overflow;
      bar.firstElementChild.style.width=(scroll.scrollWidth+bar.clientWidth-scroll.clientWidth)+'px';
      $('[data-scroll-direction="-1"]',root).disabled=scroll.scrollLeft<1;
      $('[data-scroll-direction="1"]',root).disabled=scroll.scrollLeft>=maximum-1;
      if(Math.abs(bar.scrollLeft-scroll.scrollLeft)>1)bar.scrollLeft=scroll.scrollLeft;
    }
    scroll.onscroll=updateScroll;
    bar.onscroll=()=>{if(Math.abs(scroll.scrollLeft-bar.scrollLeft)>1)scroll.scrollLeft=bar.scrollLeft;};
    root.querySelectorAll('[data-scroll-direction]').forEach(button=>button.onclick=()=>scroll.scrollBy({left:Number(button.dataset.scrollDirection)*Math.max(160,scroll.clientWidth*.7),behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'}));
    scroll.scrollLeft=left;updateScroll();
    if(typeof ResizeObserver!=='undefined'){scrollObserver=tableObserver=new ResizeObserver(updateScroll);tableObserver.observe(scroll);}
    wireAvatars();
    root.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>onDetail(b.dataset.detail));
    root.querySelectorAll('[data-sort]').forEach(b=>b.onclick=()=>{direction=sort===b.dataset.sort&&direction==='asc'?'desc':'asc';sort=b.dataset.sort;page=1;refresh();});
    $('#previous-page',root).onclick=()=>{page--;refresh();};$('#next-page',root).onclick=()=>{page++;refresh();};
  }
  async function refresh(){
    if(!root.isConnected)return;
    persist();
    const current=++generation;
    $('#export',root).disabled=true;$('#export-all',root).disabled=true;
    try{
      const result=await api('/api/admin/comparison?'+params());if(current!==generation||!root.isConnected||!root.contains($('#submission-list',root)))return;
      data=result;page=data.page;columns=data.columns;sort=data.sort;direction=data.direction;
      if(selected===null)selected=new Set(columns.map(c=>c.id));
      renderColumns();renderTable();$('#export',root).disabled=false;$('#export-all',root).disabled=false;
    }catch(error){if(current!==generation||!$('#submission-list',root))return;$('#submission-list',root).innerHTML=`<div class="empty-state"><p>${esc(error.message)}</p><button class="button subtle" id="retry-list">重试</button></div>`;$('#retry-list',root).onclick=refresh;}
  }
  async function download(all){
    const button=$(all?'#export-all':'#export',root);button.disabled=true;
    try{
      const query=params();query.set('view','comparison');if(!all)for(const c of visible())query.append('column',c.id);
      const response=await fetch('/api/admin/export?'+query);if(!response.ok)throw new Error((await response.json()).error||'导出失败');
      const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');link.href=url;link.download=`${title.replace(/[\\/:*?"<>|]/g,'_')}-报名答案${all?'全部列':'对比'}-${new Date().toISOString().slice(0,10)}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('已导出当前筛选下的全部报名记录');
    }catch(error){toast(error.message);}finally{button.disabled=false;}
  }
  $('#search',root).oninput=e=>{search=e.target.value;page=1;clearTimeout(timer);timer=setTimeout(refresh,250);};
  $('#status-filter',root).onchange=e=>{status=e.target.value;page=1;refresh();};
  if($('#event-filter',root))$('#event-filter',root).onchange=e=>{event=e.target.value;page=1;refresh();};
  $('#page-size',root).onchange=e=>{pageSize=Number(e.target.value);page=1;refresh();};
  $('#refresh-list',root).onclick=refresh;$('#export',root).onclick=()=>download(false);$('#export-all',root).onclick=()=>download(true);
  $('#column-options',root).onchange=e=>{if(!e.target.matches('[data-column]'))return;e.target.checked?selected.add(e.target.dataset.column):selected.delete(e.target.dataset.column);renderColumns();renderTable();};
  root.querySelectorAll('[data-columns]').forEach(b=>b.onclick=()=>{if(!data)return;selected=new Set(columns.filter(c=>b.dataset.columns==='all'||['player','result','role','team','q:team_preference','q:teammates','q:attitude','q:pvp','q:parkour','q:strategy','notes'].includes(c.id)||c.type==='rating').map(c=>c.id));renderColumns();renderTable();});
  $('#search',root).value=search;$('#status-filter',root).value=status;$('#page-size',root).value=String(pageSize);if($('#event-filter',root))$('#event-filter',root).value=event;
  refresh();return {refresh};
}
