const controls='a,button,input,select,textarea,label,summary,[contenteditable]';

export function wireRoundCards(root, open) {
  root.querySelectorAll('[data-round-card]').forEach(card=>{
    card.addEventListener('click',event=>{
      if(event.defaultPrevented||event.button!==0||event.target.closest(controls))return;
      open(card.dataset.roundCard);
    });
    card.addEventListener('keydown',event=>{
      if(event.target!==card||event.defaultPrevented||!['Enter',' '].includes(event.key))return;
      event.preventDefault();
      open(card.dataset.roundCard);
    });
  });
}
