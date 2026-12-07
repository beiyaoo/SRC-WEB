import { esc } from './common.js';
import { streamsAvailable } from './bilibili.js';

 
export class LeaguePicker {
  constructor(root, onSelect) {
    this.root = root;
    this.trigger = root.querySelector('#eventSelect');
    this.menu = root.querySelector('#eventMenu');
    this.name = root.querySelector('#eventSelectedName');
    this.onSelect = onSelect;
    this.trigger.onclick = () => this.menu.hidden ? this.open() : this.close();
    this.menu.onclick = event => {
      const option = event.target.closest('[data-event-id]');
      if (!option) return;
      const id = option.dataset.eventId;
      this.close();
      if (id !== this.value) this.onSelect(id);
    };
    root.addEventListener('keydown', event => this.keydown(event));
    document.addEventListener('pointerdown', event => { if (!root.contains(event.target)) this.close(false); });
    root.addEventListener('focusout', event => {
      if (!root.contains(event.relatedTarget)) this.close(false);
    });
  }
  set(events, value, debug = false, { activeEventId = events.find(event => event.active)?.id, now = Date.now() } = {}) {
    this.value = value;
    const selected = events.find(event => event.id === value);
    const name = selected?.name || '暂无已发布联赛';
    this.name.textContent = name;
    this.trigger.title = name;
    this.trigger.setAttribute('aria-label', `切换联赛：${name}`);
    this.trigger.disabled = debug || !events.length;
    const focusedId = this.menu.contains(document.activeElement) ? document.activeElement.dataset.eventId : null;
    const isCurrent = event => event.status !== 'ended' || streamsAvailable(event, now, activeEventId);
    this.menu.innerHTML = [{ label: '当前联赛', events: events.filter(isCurrent) }, { label: '往届联赛', events: events.filter(event => !isCurrent(event)) }]
      .filter(group => group.events.length).map(group => `<div role="group" aria-label="${group.label}"><div class="league-group-label" aria-hidden="true">${group.label}</div>${group.events.map(event => `<button type="button" role="option" tabindex="-1" class="league-option" data-event-id="${esc(event.id)}" aria-selected="${event.id === value}"><span>${esc(event.name)}</span><span class="league-option-check" aria-hidden="true">${event.id === value ? '✓' : ''}</span></button>`).join('')}</div>`).join('');
    if (this.trigger.disabled) this.close(false);
    else if (focusedId && !this.menu.hidden) (this.options().find(option => option.dataset.eventId === focusedId) || this.options()[0])?.focus({ preventScroll: true });
  }
  options() { return [...this.menu.querySelectorAll('[role="option"]')]; }
  open() {
    if (this.trigger.disabled) return;
    this.menu.hidden = false;
    this.trigger.setAttribute('aria-expanded', 'true');
    (this.menu.querySelector('[aria-selected="true"]') || this.options()[0])?.focus({ preventScroll: true });
  }
  close(restoreFocus = true) {
    if (this.menu.hidden) return;
    this.menu.hidden = true;
    this.trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.trigger.focus({ preventScroll: true });
  }
  keydown(event) {
    if (event.key === 'Escape' && !this.menu.hidden) { event.preventDefault(); this.close(); return; }
    if (event.key === 'Tab') { this.close(); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || this.trigger.disabled) return;
    if (this.menu.hidden) {
      if (event.key === 'Home' || event.key === 'End') return;
      event.preventDefault(); this.open(); return;
    }
    event.preventDefault();
    const options = this.options(), index = options.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  }
}
