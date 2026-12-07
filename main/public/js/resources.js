 
(function () {
  'use strict';

  var trigger = document.getElementById('btn-resource-pack');
  var dialog = document.getElementById('resource-dialog');
  var closeButton = document.getElementById('resource-dialog-close');
  var input = document.getElementById('resource-acknowledgement');
  var phraseLabel = document.getElementById('resource-acknowledgement-phrase');
  var confirm = document.getElementById('resource-confirm');
  var status = document.getElementById('resource-status');
  var archiveNote = document.getElementById('resource-archive-note');
  var heroStatus = document.getElementById('resource-link-status');
  if (!trigger || !dialog || !closeButton || !input || !phraseLabel || !confirm || !status || !heroStatus) return;

  var phrase = '我已知晓本项目资源包非个人使用需获得授权';
  var links = {
    resourcePack: { state: 'loading', url: '' }
  };
  var composing = false;
  var submitting = false;
  var opening = false;
  var manualBlocked = false;
  var lastTypedValue = '';
  var lastFocused = trigger;
  var backdropPressed = false;
  heroStatus.hidden = true;
  phraseLabel.textContent = phrase;
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', 'resource-dialog');

  function configuredLink(value) {
    if(value==='/open-source/resource')return {state:'ready',url:value};
    return {state:value?'invalid':'empty',url:''};
  }

  function unavailableText(link, label) {
    if (link.state === 'loading') return label + '链接正在加载，请稍候。';
    if (link.state === 'empty') return label + '链接尚未公布，请留意后续公告。';
    if (link.state === 'invalid') return label + '链接暂不可用，请稍后再试。';
    if (link.state === 'error') return label + '链接加载失败，请刷新页面后重试。';
    return '';
  }

  function updateConfirmation() {
    var ready = links.resourcePack.state === 'ready';
    var acknowledged = !composing && input.value.trim() === phrase;
    confirm.disabled = submitting || !ready || !acknowledged;
    if (!ready) {
      status.textContent = unavailableText(links.resourcePack, '资源包') + '你仍可阅读资源使用说明。';
    } else if (submitting) {
      status.textContent = '正在校验登录状态和确认文字…';
    } else if (manualBlocked) {
      status.textContent = '请手动输入确认文字，不支持复制、粘贴或拖入。';
    } else if (composing) {
      status.textContent = '请完成中文输入后再确认。';
    } else if (acknowledged) {
      status.textContent = '确认文字一致，现在可以打开资源包。';
    } else {
      status.textContent = input.value.trim() ? '输入内容需与上方确认文字完全一致。' : '请阅读使用说明，并输入上方完整确认文字。';
    }
  }

  function updateLinks() {
    updateConfirmation();
  }

  function showHeroStatus(message) {
    heroStatus.textContent = message;
    heroStatus.hidden = !message;
  }

  function updateLabel(button, configured) {
    var label = button.querySelector('.btn-text');
    if (label && configured && typeof configured.label === 'string' && configured.label.trim()) {
      label.textContent = configured.label.trim();
    }
  }

  function setScrollLock(locked) {
    document.documentElement.classList.toggle('resource-dialog-open', locked);
    document.body.classList.toggle('resource-dialog-open', locked);
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  trigger.addEventListener('click', async function () {
    if (dialog.open || opening) return;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : trigger;
    opening = true;
    trigger.disabled = true;
    var authenticated;
    try { authenticated = await refreshMetadata(); }
    finally { opening = false; trigger.disabled = false; }
    if (!authenticated) return;
    input.value = '';
    lastTypedValue = '';
    manualBlocked = false;
    composing = false;
    backdropPressed = false;
    dialog.returnValue = '';
    updateConfirmation();
    setScrollLock(true);
    try {
      dialog.showModal();
      closeButton.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    } catch (error) {
      setScrollLock(false);
      showHeroStatus('当前浏览器无法打开资源说明，请更新浏览器后重试。');
    }
  });

  closeButton.addEventListener('click', function (event) {
    event.preventDefault();
    closeDialog();
  });
  dialog.addEventListener('cancel', function (event) {
    event.preventDefault();
    closeDialog();
  });
  dialog.addEventListener('close', function () {
    if (dialog.open) return;
    setScrollLock(false);
    backdropPressed = false;
    var focusTarget = lastFocused && lastFocused.isConnected ? lastFocused : trigger;
    focusTarget.focus({ preventScroll: true });
  });

  function isBackdrop(event) {
    if (event.target !== dialog) return false;
    var bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom;
  }
  dialog.addEventListener('pointerdown', function (event) { backdropPressed = isBackdrop(event); });
  dialog.addEventListener('click', function (event) {
    if (backdropPressed && isBackdrop(event)) closeDialog();
    backdropPressed = false;
  });

  input.addEventListener('compositionstart', function () { composing = true; updateConfirmation(); });
  input.addEventListener('compositionend', function () { composing = false; updateConfirmation(); });
  input.addEventListener('input', function (event) {
    if (/^insertFrom(?:Paste|Drop|Yank)/.test(event.inputType || '')) {
      input.value = lastTypedValue;
      manualBlocked = true;
      updateConfirmation();
      return;
    }
    lastTypedValue = input.value;
    manualBlocked = false;
    if (event.isComposing) composing = true;
    updateConfirmation();
  });
  input.addEventListener('keydown', function (event) {
    if (((event.ctrlKey || event.metaKey) && /^[cvx]$/i.test(event.key)) || (event.shiftKey && event.key === 'Insert')) {
      blockClipboard(event);
      return;
    }
    if (event.key !== 'Enter' || event.isComposing || composing || event.keyCode === 229) return;
    event.preventDefault();
    if (!confirm.disabled) confirm.click();
  });

  function blockClipboard(event) {
    event.preventDefault();
    manualBlocked = true;
    updateConfirmation();
  }
  ['copy','cut','paste','drop','contextmenu'].forEach(function (name) { input.addEventListener(name,blockClipboard); });
  ['copy','cut','contextmenu','dragstart','selectstart'].forEach(function (name) { phraseLabel.addEventListener(name,blockClipboard); });
  input.addEventListener('beforeinput',function (event) { if (/^insertFrom(?:Paste|Drop|Yank)/.test(event.inputType || '')) blockClipboard(event); });
  document.addEventListener('copy',function (event) {
    if (!dialog.open) return;
    var selection = window.getSelection();
    if (!selection) return;
    for (var i=0;i<selection.rangeCount;i++) if (selection.getRangeAt(i).intersectsNode(phraseLabel)) { blockClipboard(event); return; }
  });

  confirm.addEventListener('click', async function (event) {
    event.preventDefault();
    if (submitting || !dialog.open || composing || input.value.trim() !== phrase || links.resourcePack.state !== 'ready') {
      updateConfirmation();
      return;
    }
    var popup = window.open('about:blank','_blank');
    if (popup) popup.opener = null;
    submitting = true;
    input.disabled = true;
    updateConfirmation();
    try {
      var response = await fetch('/api/open-source/confirm',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({acknowledgement:input.value.trim()})});
      var data = await response.json();
      if (response.status === 401) { if (popup) popup.close(); window.location.assign(data.loginUrl || '/open-source/'); return; }
      if (!response.ok) throw Error(data.message || '确认失败，请稍后重试。');
      if (!/^\/open-source\/resource\?ticket=[a-f0-9]{64}$/.test(data.url)) throw Error('下载地址暂不可用，请刷新后重试。');
      if (popup) popup.location.replace(data.url);
      else window.location.assign(data.url);
      showHeroStatus('正在打开资源包下载。');
      dialog.close('confirmed');
    } catch (error) {
      if (popup) popup.close();
      status.textContent = error.message || '确认失败，请稍后重试。';
    } finally {
      submitting = false;
      input.disabled = false;
      confirm.disabled = composing || input.value.trim() !== phrase || links.resourcePack.state !== 'ready';
    }
  });

  updateLinks();
  async function refreshMetadata() {
    try {
    var response = await fetch('/api/open-source',{cache:'no-store',credentials:'same-origin'});
    var data = await response.json();
    if (response.status === 401) { window.location.assign(data.loginUrl || '/open-source/'); return false; }
    if (!response.ok) throw Error('资源包信息暂不可用，请刷新后重试。');
    if (!data || typeof data !== 'object') throw new Error('Site configuration unavailable');
    var configured = data.links || {};
    links.resourcePack = configuredLink(configured.resourcePack && configured.resourcePack.url);
    if (archiveNote) {
      var name = typeof configured.resourcePack?.archiveName === 'string' ? configured.resourcePack.archiveName.trim().slice(0, 80) : '';
      archiveNote.textContent = name ? '本网站目前存档的是“' + name + '”的资源包。' : '本网站目前存档的资源包名称待公布。';
    }
    updateLabel(trigger, configured.resourcePack);
    updateLinks();
    return true;
    } catch (error) {
    links.resourcePack = { state: 'error', url: '' };
    if (archiveNote) archiveNote.textContent = '当前存档信息暂时无法读取，请刷新页面后重试。';
    updateLinks();
    showHeroStatus(error.message || '资源包信息加载失败，请刷新后重试。');
    return false;
    }
  }
  void refreshMetadata();
})();
