let installed = false;

export function setupAvatarTooltip() {
  if (installed) return;
  installed = true;
  let tooltip, anchor;
  const changes = new MutationObserver(() => {
    if (anchor && (!anchor.isConnected || anchor.closest('dialog:not([open])'))) hide();
  });
  function hide() {
    anchor?.removeAttribute('aria-describedby');
    anchor = null;
    changes.disconnect();
    if (!tooltip) return;
    if (typeof tooltip.hidePopover === 'function' && tooltip.matches(':popover-open')) tooltip.hidePopover();
    tooltip.hidden = true;
  }
  function show(face) {
    hide();
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.id = 'avatar-id-tooltip';
      tooltip.className = 'avatar-id-tooltip';
      tooltip.setAttribute('role', 'tooltip');
      if (typeof tooltip.showPopover === 'function') tooltip.setAttribute('popover', 'manual');
      document.body.append(tooltip);
    }
    const host = typeof tooltip.showPopover === 'function' ? document.body : face.closest('dialog[open]') || document.body;
    if (tooltip.parentElement !== host) host.append(tooltip);
    anchor = face;
    tooltip.textContent = face.dataset.playerName;
    tooltip.style.left = '8px';
    tooltip.style.top = '8px';
    tooltip.hidden = false;
    if (typeof tooltip.showPopover === 'function') tooltip.showPopover();
    face.setAttribute('aria-describedby', tooltip.id);
    const box = face.getBoundingClientRect(), tip = tooltip.getBoundingClientRect();
    const left = Math.max(8, Math.min(innerWidth - tip.width - 8, box.left + (box.width - tip.width) / 2));
    const top = box.top >= tip.height + 16 ? box.top - tip.height - 8 : box.bottom + 8;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(8, Math.min(innerHeight - tip.height - 8, top))}px`;
    changes.observe(document.body, { childList: true, subtree: true });
  }
  document.addEventListener('pointerover', event => {
    if (event.pointerType !== 'mouse' || !(event.target instanceof Element)) return;
    const face = event.target.closest('svg.avatar[data-player-name]');
    if (face && face !== anchor) show(face);
  });
  document.addEventListener('pointerout', event => {
    if (anchor && (!(event.relatedTarget instanceof Node) || !anchor.contains(event.relatedTarget))) hide();
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('close', hide, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
}
