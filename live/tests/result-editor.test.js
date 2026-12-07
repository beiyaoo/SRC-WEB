import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setupResultEditor} from '../public/result-editor.js';

class Element {
  constructor() { this.value = ''; this.hidden = false; this.disabled = false; this.children = []; }
  replaceChildren(...children) { this.children = children; }
  add(child) { this.children.push(child); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  remove() {}
}

function fixture(t, initial = {}) {
  const previous = new Map(['document', 'Option'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const nodes = new Map(['resultEditor','resultForm','resultTypeHint','resultPublicEndNoteField','manageResult',
    'resultEditorTitle','resultEventName','resultEditorHint','resultSave','resultError'].map(id => [id,new Element()]));
  const form = nodes.get('resultForm');
  form.elements = Object.fromEntries(['winner','reason','endReasonType','publicEndNote'].map(name => [name,new Element()]));
  globalThis.document = {getElementById: id => nodes.get(id), createElement: () => new Element()};
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  t.mock.method(globalThis, 'setTimeout', () => 0);
  t.after(() => { for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis,key,descriptor); else delete globalThis[key]; });
  let current = {id:'fixture-event'}, state = {name:'测试赛事', ended:true, teams:['红队','蓝队'], winner:'红队',
    reasonType:'normal', revision:7, publicEndNote:'', ...initial};
  let pending, confirmation = true, failure;
  const patches = [], loads = [], confirmations = [];
  setupResultEditor({
    admin: async (url, options) => {
      if (!options) return structuredClone(state);
      patches.push({url, body:JSON.parse(options.body)});
      if (failure) throw failure;
      return {ok:true};
    },
    busy: (_button, work) => (pending = work()), getEvent: () => current,
    loadEvents: async id => loads.push(id),
    confirmAction: async (...args) => { confirmations.push(args); return confirmation; },
  });
  return {form, nodes, patches, loads, confirmations,
    open: () => nodes.get('manageResult').onclick(),
    type(value) { form.elements.endReasonType.value = value; form.elements.endReasonType.onchange(); },
    async save() { form.onsubmit({preventDefault() {}, submitter:nodes.get('resultSave')}); return pending; },
    replaceState(value, eventId = current.id) { state = {...state,...value}; current = {id:eventId}; },
    setConfirmation(value) { confirmation = value; },
    fail(error) { failure = error; },
  };
}

test('existing custom explanations are editable, while changing the ending type preserves only the current dialog draft', async t => {
  const f = fixture(t,{reasonType:'custom',publicEndNote:'天气原因，赛事延期'});
  await f.open();
  assert.equal(f.form.elements.publicEndNote.value,'天气原因，赛事延期');
  assert.equal(f.nodes.get('resultPublicEndNoteField').hidden,false);
  assert.equal(f.form.elements.publicEndNote.disabled,false);
  f.form.elements.publicEndNote.value = '本次弹框中的新说明';
  for (const type of ['normal','system-fault']) {
    f.type(type);
    assert.equal(f.nodes.get('resultPublicEndNoteField').hidden,true);
    assert.equal(f.form.elements.publicEndNote.disabled,true);
    assert.equal(f.form.elements.publicEndNote.value,'本次弹框中的新说明');
  }
  f.type('custom');
  assert.equal(f.form.elements.publicEndNote.value,'本次弹框中的新说明');
  f.nodes.get('resultEditor').close();
  await f.open();
  assert.equal(f.form.elements.publicEndNote.value,'天气原因，赛事延期','reopening reloads the saved explanation');
  f.replaceState({reasonType:'custom',publicEndNote:''},'another-event');
  await f.open();
  assert.equal(f.form.elements.publicEndNote.value,'','an unsaved explanation never leaks into a different event');
});

test('custom saves carry a separate public explanation, and explicit blank clears the saved explanation', async t => {
  const f = fixture(t,{reasonType:'custom',publicEndNote:'原公开说明'});
  await f.open();
  f.form.elements.reason.value = '内部操作原因';
  f.form.elements.publicEndNote.value = '  现场电力中断，另行安排  ';
  await f.save();
  assert.deepEqual(f.patches[0],{url:'/events/fixture-event/result',body:{action:'champion',confirmName:'测试赛事',
    revision:7,winner:'红队',reason:'内部操作原因',endReasonType:'custom',publicEndNote:'现场电力中断，另行安排'}});
  assert.deepEqual(f.loads,['fixture-event']);
  assert.equal(f.nodes.get('resultEditor').open,false);
  await f.open();
  assert.equal(f.form.elements.reason.value,'','private audit reasons are never prefilled');
  f.form.elements.reason.value = '清除公开说明';
  f.form.elements.publicEndNote.value = '   ';
  await f.save();
  assert.equal(f.patches[1].body.publicEndNote,'');
});

test('normal and system-fault saves omit a hidden custom draft from the request', async t => {
  const f = fixture(t,{reasonType:'custom',publicEndNote:'公开草稿'});
  for (const type of ['normal','system-fault']) {
    await f.open();
    f.form.elements.reason.value = '内部更正原因';
    f.type(type);
    await f.save();
    const body = f.patches.at(-1).body;
    assert.equal(body.endReasonType,type);
    assert.equal(Object.hasOwn(body,'publicEndNote'),false);
    assert.equal(body.reason,'内部更正原因');
  }
});

test('new endings require the existing confirmation before any public explanation is saved', async t => {
  const f = fixture(t,{ended:false,reasonType:'normal'});
  await f.open();
  assert.equal(f.nodes.get('resultPublicEndNoteField').hidden,true);
  f.type('custom');
  f.form.elements.publicEndNote.value = '本届比赛取消';
  f.form.elements.reason.value = '内部裁判决议';
  f.setConfirmation(false);
  await f.save();
  assert.equal(f.patches.length,0);
  assert.equal(f.nodes.get('resultEditor').open,true);
  assert.equal(f.form.elements.publicEndNote.value,'本届比赛取消');
  f.setConfirmation(true);
  await f.save();
  assert.equal(f.patches[0].body.action,'finish');
  assert.equal(f.patches[0].body.publicEndNote,'本届比赛取消');
  assert.equal(f.confirmations.length,2);
});

test('rejected saves leave the explanation available to correct and show the administrator error', async t => {
  const f = fixture(t,{reasonType:'custom'});
  await f.open();
  f.form.elements.publicEndNote.value = '<不能作为公开文字>';
  f.form.elements.reason.value = '管理员修改';
  f.fail(new Error('公开结束说明不能包含 HTML 标记'));
  await assert.rejects(f.save(),/不能包含 HTML/);
  assert.equal(f.nodes.get('resultEditor').open,true);
  assert.equal(f.nodes.get('resultError').hidden,false);
  assert.equal(f.nodes.get('resultError').textContent,'公开结束说明不能包含 HTML 标记');
  assert.equal(f.form.elements.publicEndNote.value,'<不能作为公开文字>');
  assert.deepEqual(f.loads,[]);
});
