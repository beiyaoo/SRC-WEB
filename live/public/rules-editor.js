import { $, toast } from './common.js';

export function setupRulesEditor(admin, busy) {
  let revision, defaults;
  const dialog = $('rulesEditor'), form = $('rulesForm'), list = $('rulesItems');
  function add(item = { title: '', body: '' }) {
    if (list.children.length >= 12) return;
    const row = document.createElement('div'); row.className = 'rules-editor-item';
    row.innerHTML = '<label class="field">条目标题<input data-rule-title required maxlength="200"></label><label class="field">条目说明<textarea data-rule-body required rows="3" maxlength="2000"></textarea></label><button class="button danger" type="button" data-rule-remove>删除条目</button>';
    row.querySelector('[data-rule-title]').value = item.title;
    row.querySelector('[data-rule-body]').value = item.body;
    row.querySelector('[data-rule-remove]').onclick = () => { row.remove(); controls(); };
    list.append(row); controls();
  }
  function controls() {
    $('addRuleItem').disabled = list.children.length >= 12;
    list.querySelectorAll('[data-rule-remove]').forEach(button => button.disabled = list.children.length <= 1);
  }
  function show(rules) {
    form.elements.eyebrow.value = rules.eyebrow; form.elements.title.value = rules.title;
    list.replaceChildren(); rules.items.forEach(add);
  }
  $('editRules').onclick = () => busy($('editRules'), async () => {
    const result = await admin('/rules'); revision = result.revision; defaults = result.defaults;
    show(result.rules); dialog.showModal();
  });
  $('addRuleItem').onclick = () => { add(); list.lastElementChild.querySelector('input').focus(); };
  $('defaultRules').onclick = () => show(defaults);
  form.onsubmit = event => {
    event.preventDefault();
    busy(event.submitter, async () => {
      const rules = { eyebrow: form.elements.eyebrow.value, title: form.elements.title.value, items: [...list.children].map(row => ({ title: row.querySelector('input').value, body: row.querySelector('textarea').value })) };
      const result = await admin('/rules', { method: 'PATCH', body: JSON.stringify({ rules, revision }) });
      revision = result.revision; dialog.close(); toast('规则介绍已保存，前台已更新');
    });
  };
}
