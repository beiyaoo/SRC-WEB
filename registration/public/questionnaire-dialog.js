import {esc,pretty} from './shared.js';

export function answerList(questions,answers,notes){
  const rows=questions.map((question,index)=>{
    const value=answers[question.id],text=pretty(value),wide=['textarea','checkbox'].includes(question.type)||text.length>120;
    const answer=Array.isArray(value)&&value.length?`<ul class="questionnaire-answer-options">${value.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:`<p class="${text==='未填写'?'answer-empty':''}">${esc(text)}</p>`;
    return `<div class="questionnaire-answer ${wide?'questionnaire-wide':''}"><dt><span class="questionnaire-number">${String(index+1).padStart(2,'0')}</span>${esc(question.title)}</dt><dd>${answer}</dd></div>`;
  });
  if(notes)rows.push(`<div class="questionnaire-answer questionnaire-wide"><dt>管理备注</dt><dd><p>${esc(notes)}</p></dd></div>`);
  return `<dl class="questionnaire-answer-grid">${rows.join('')}</dl>`;
}

export function showQuestionnaireDialog(dialog,{title,subtitle='',body,footer='',closeLabel='关闭问卷'}){
  dialog.classList.add('questionnaire-dialog');
  dialog.setAttribute('aria-labelledby','questionnaire-dialog-title');
  dialog.innerHTML=`<header class="questionnaire-dialog-header"><div><h2 id="questionnaire-dialog-title">${esc(title)}</h2>${subtitle?`<p>${esc(subtitle)}</p>`:''}</div><button type="button" class="button subtle small close-questionnaire" id="close-record" aria-label="${esc(closeLabel)}"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><span>关闭</span></button></header><div class="questionnaire-dialog-body" tabindex="0">${body}</div>${footer?`<footer class="questionnaire-dialog-footer">${footer}</footer>`:''}`;
  dialog.querySelector('#close-record').onclick=()=>dialog.close();
  if(!dialog.open){
    dialog.addEventListener('close',()=>{dialog.classList.remove('questionnaire-dialog');dialog.removeAttribute('aria-labelledby');},{once:true});
    dialog.showModal();
  }
  dialog.querySelector('.questionnaire-dialog-body').scrollTop=0;
}
