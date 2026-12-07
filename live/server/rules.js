import path from 'node:path';
import { createHash } from 'node:crypto';
import { defaultRules } from '../public/rules.js';
import { fail, object } from './validation.js';

export function validateRules(input) {
  object(input);
  const text = (value, label, max) => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(`${label}须为 1–${max} 个字符`);
    return value.trim();
  };
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 12) fail('规则介绍须包含 1–12 条');
  return {
    eyebrow: text(input.eyebrow, '顶部小标题', 100),
    title: text(input.title, '规则标题', 200),
    items: input.items.map(item => {
      object(item);
      return { title: text(item.title, '条目标题', 200), body: text(item.body, '条目说明', 2000) };
    }),
  };
}

export class RulesStore {
  constructor(storage, dataFile) { this.storage = storage; this.file = path.join(path.dirname(dataFile), 'rules.json'); }
  read() {
    const rules = this.storage.read(this.file) || structuredClone(defaultRules);
    const revision = createHash('sha256').update(JSON.stringify(rules)).digest('hex');
    return { rules, revision };
  }
  save(input) {
    object(input);
    const rules = validateRules(input.rules);
    return this.storage.transaction(() => {
      if (input.revision !== this.read().revision) fail('规则已被其他管理员修改，请重新打开后再保存', 409);
      this.storage.write(this.file, rules);
      return this.read();
    });
  }
}
