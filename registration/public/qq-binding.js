import {api} from './shared.js';

const mounts = new WeakMap();
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
async function newBindingCode() {
  if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) throw Error('请通过 HTTPS 安全连接打开账号页面后获取绑定验证码。');
  const maximum = Math.floor(256 / alphabet.length) * alphabet.length;
  let code = '';
  while (code.length < 10) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    for (const byte of bytes) {
      if (byte < maximum) code += alphabet[byte % alphabet.length];
      if (code.length === 10) break;
    }
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  const codeHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return {code, codeHash};
}

export function mountQqBinding(host, player, {isCurrent = () => true} = {}) {
  const previous = mounts.get(host);
  if (previous?.uuid === player.uuid && previous.section.isConnected) {
    previous.refresh();
    return;
  }
  previous?.dispose();
  const section = document.createElement('section');
  section.className = 'qq-binding-panel';
  section.setAttribute('aria-label', 'QQ 机器人绑定');
  const title = document.createElement('h2'); title.textContent = 'QQ 机器人绑定';
  const note = document.createElement('p'); note.className = 'qq-binding-note';
  note.textContent = 'QQ 官方身份标识按群区分，请在每个需要提醒的比赛群分别 @机器人并发送绑定指令。分队公布时会提醒已绑定的 QQ；未绑定时仅显示文字 @玩家 ID。';
  const status = document.createElement('p'); status.className = 'qq-binding-status'; status.setAttribute('role', 'status'); status.textContent = '正在查询绑定状态…';
  const controls = document.createElement('div'); controls.className = 'button-row';
  const button = (label, action) => {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'button'; node.textContent = label;
    node.addEventListener('click', action); controls.append(node); return node;
  };
  const issueButton = button('获取绑定验证码', () => void issue());
  const refreshButton = button('刷新绑定状态', () => void refresh(true));
  const unbindButton = button('解除 QQ 绑定', () => void unbind()); unbindButton.hidden = true;
  const commandBox = document.createElement('div'); commandBox.className = 'qq-binding-command'; commandBox.hidden = true;
  const label = document.createElement('label'); label.textContent = '复制后在比赛群发送（请勿转发验证码）';
  const commandInput = document.createElement('input'); commandInput.className = 'input'; commandInput.type = 'text'; commandInput.readOnly = true;
  commandInput.autocomplete = 'off'; commandInput.spellcheck = false; commandInput.setAttribute('aria-label', 'QQ 一次性绑定指令');
  label.append(commandInput);
  const copyButton = document.createElement('button'); copyButton.type = 'button'; copyButton.className = 'button'; copyButton.textContent = '复制绑定指令';
  const expiry = document.createElement('p'); expiry.className = 'qq-binding-note';
  commandBox.append(label, copyButton, expiry);
  const feedback = document.createElement('p'); feedback.className = 'qq-binding-feedback'; feedback.setAttribute('role', 'status');
  section.append(title, note, status, controls, commandBox, feedback); host.append(section);

  let disposed = false, busy = false, enabled = false, bound = false, groupCount = 0, expiresAt = 0, cooldownUntil = 0, lastRefresh = 0;
  let request, timer;
  const alive = () => !disposed && section.isConnected && mounts.get(host)?.section === section;
  const mayAct = () => alive() && isCurrent();
  function clearCommand() { commandInput.value = ''; commandBox.hidden = true; expiresAt = 0; }
  function dispose() { disposed = true; clearTimeout(timer); request?.abort(); clearCommand(); }
  function update() {
    if (!alive()) return;
    const locked = busy || !isCurrent();
    const cooldown = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    issueButton.disabled = locked || !enabled || cooldown > 0;
    issueButton.textContent = cooldown ? `${cooldown} 秒后可重新获取` : bound ? '获取其他比赛群绑定码' : '获取绑定验证码';
    refreshButton.disabled = locked; unbindButton.disabled = locked || !enabled;
    unbindButton.hidden = !bound; copyButton.disabled = locked;
    if (expiresAt) {
      const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
      if (!seconds) { clearCommand(); feedback.textContent = '绑定验证码已过期，请重新获取。'; }
      else expiry.textContent = `剩余 ${Math.ceil(seconds / 60)} 分钟，一次使用后立即失效。QQ 已绑定时，在新增比赛群仍需再绑定一次。`;
    }
  }
  function apply(value) {
    const nextBound = value.bound === true, nextGroupCount = Number(value.groupCount) || 0;
    if (nextBound !== bound || nextGroupCount !== groupCount) clearCommand();
    enabled = value.enabled === true; bound = nextBound; groupCount = nextGroupCount;
    status.textContent = !enabled ? 'QQ 机器人尚未启用，请等待管理员完成配置。' : bound
      ? `已在 ${groupCount} 个群完成 QQ 绑定。各群需分别绑定，官方身份标识不能跨群复用，也不显示 QQ 号码。`
      : '尚未绑定 QQ。验证码只用于绑定当前玩家账号，不影响网站登录。';
  }
  async function perform(action) {
    if (!mayAct() || busy) return;
    busy = true; feedback.textContent = ''; feedback.classList.remove('field-error'); update();
    request = new AbortController();
    try { await action(request.signal); }
    catch (error) {
      if (mayAct() && error.name !== 'AbortError') {
        if (error.status === 401) { clearCommand(); enabled = false; status.textContent = '登录已过期，请重新登录后绑定。'; }
        feedback.textContent = error.message; feedback.classList.add('field-error');
      }
    } finally { busy = false; request = null; update(); }
  }
  async function refresh(force = false) {
    if (!force && Date.now() - lastRefresh < 10000) return;
    if (!mayAct() || busy) return;
    lastRefresh = Date.now();
    await perform(async signal => {
      const value = await api('/api/player/qq-binding', {signal});
      if (!mayAct()) return;
      apply(value); lastRefresh = Date.now();
    });
  }
  async function issue() {
    await perform(async signal => {
      clearCommand();
      const {code, codeHash} = await newBindingCode();
      if (!mayAct()) return;
      const value = await api('/api/player/qq-binding/code', {method: 'POST', body: JSON.stringify({codeHash}), signal});
      if (!mayAct()) return;
      if (!Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) throw Error('未能获取有效绑定指令，请重试。');
      commandInput.value = '/绑定+' + code; expiresAt = value.expiresAt; cooldownUntil = Date.now() + 60000; commandBox.hidden = false;
      feedback.textContent = '请在需要接收分队通知的比赛群 @机器人，并发送上方完整指令。重新获取会使上一个验证码失效。';
    });
  }
  async function unbind() {
    if (!mayAct() || !window.confirm('解除绑定后，机器人将无法 @你的 QQ，所有未使用的绑定验证码也会失效。确定解除？')) return;
    await perform(async signal => {
      await api('/api/player/qq-binding', {method: 'DELETE', body: '{}', signal});
      if (!mayAct()) return;
      clearCommand(); apply({enabled, bound: false, groupCount: 0}); feedback.textContent = '已解除 QQ 绑定。';
    });
  }
  copyButton.addEventListener('click', async () => {
    if (!mayAct() || !commandInput.value || expiresAt <= Date.now()) return;
    try {
      await navigator.clipboard.writeText(commandInput.value);
      if (mayAct()) feedback.textContent = '绑定指令已复制，请在比赛群 @机器人后发送。';
    } catch {
      if (mayAct()) { commandInput.focus(); commandInput.select(); feedback.textContent = '请手动复制已选中的绑定指令。'; }
    }
  });
  mounts.set(host, {uuid: player.uuid, section, refresh, dispose});
  function tick() {
    if (!alive()) { dispose(); return; }
    update();
    if (document.visibilityState !== 'hidden') void refresh();
    timer = setTimeout(tick, 1000);
  }
  update(); void refresh(true); timer = setTimeout(tick, 1000);
}
