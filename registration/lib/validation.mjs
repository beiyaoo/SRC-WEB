import { deadlineTimestamp } from '../public/registration-time.js';
import { orderedQuestions, protectedQuestions, resolveQuestions } from '../public/question-flow.js';

export class HttpError extends Error {
  constructor(status, message, fields) { super(message); this.status = status; this.fields = fields; }
}
export function validateAnswers(questions, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new HttpError(400, '报名内容格式不正确');
  const fields = {}, clean = {};
  for (const q of resolveQuestions(questions, answers).questions) {
    const value = answers[q.id];
    const empty = value == null || value === '' || (Array.isArray(value) && value.length === 0);
    if (empty) { if (q.required) fields[q.id] = '请完成这一题'; continue; }
    if (q.type === 'text' || q.type === 'textarea') {
      if (typeof value !== 'string' || value.length > 4000 || (q.required && !value.trim())) fields[q.id] = '请填写有效内容（最多 4000 字）';
      else clean[q.id] = value.trim();
    } else if (q.type === 'radio') {
      if (typeof value !== 'string' || !q.options.includes(value)) fields[q.id] = '请选择有效选项'; else clean[q.id] = value;
    } else if (q.type === 'checkbox') {
      if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !q.options.includes(v)) || new Set(value).size !== value.length) fields[q.id] = '请选择有效选项';
      else if (value.length < (q.minSelections || (q.required ? 1 : 0))) fields[q.id] = `请至少选择 ${q.minSelections || 1} 项`;
      else clean[q.id] = value;
    } else if (q.type === 'rating') {
      if (!Number.isInteger(value) || value < 0 || value > 10) fields[q.id] = '请选择 0–10 的评分'; else clean[q.id] = value;
    }
  }
  if (!/^[A-Za-z0-9_]{3,16}$/.test(clean.mc_username || '')) fields.mc_username = '正版 ID 应为 3–16 位英文字母、数字或下划线';
  if (questions.some(q => q.id === 'contact_email' && q.enabled) && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/i.test(clean.contact_email || '')) fields.contact_email = '请填写有效的邮箱，例如 123456@qq.com';
  if (clean.contact_email) clean.contact_email = clean.contact_email.toLowerCase();
  if (Object.keys(fields).length) throw new HttpError(400, '请检查标记的题目', fields);
  return clean;
}
export function validateSchema(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 80) throw new HttpError(400, '问卷需包含 1–80 道题');
  const ids = new Set();
  const questions = input.questions.map(q => {
    if (!q || !/^[a-zA-Z0-9_-]{1,64}$/.test(q.id) || ids.has(q.id)) throw new HttpError(400, '题目 ID 重复或格式不正确');
    ids.add(q.id);
    if (!['text', 'textarea', 'radio', 'checkbox', 'rating'].includes(q.type) || !['basic', 'preferences', 'skills', 'confirm'].includes(q.section)) throw new HttpError(400, '题型或分组不正确');
    if (typeof q.title !== 'string' || !q.title.trim() || q.title.length > 300) throw new HttpError(400, '题目标题需为 1–300 字');
    const options = ['radio', 'checkbox'].includes(q.type) ? q.options : [];
    if (!Array.isArray(options) || options.length > 30 || options.some(v => typeof v !== 'string' || !v.trim() || v.length > 500) || new Set(options).size !== options.length || (['radio', 'checkbox'].includes(q.type) && options.length < 1)) throw new HttpError(400, '选择题需有 1–30 个不重复的选项');
    const minSelections = q.type === 'checkbox' ? Number(q.minSelections || 0) : 0;
    if (!Number.isInteger(minSelections) || minSelections < 0 || minSelections > options.length) throw new HttpError(400, '最少选择数不能超过选项数');
    return { id: q.id, title: q.title.trim(), type: q.type, section: q.section, required: !!q.required, enabled: !!q.enabled, description: String(q.description || '').slice(0, 1000), placeholder: String(q.placeholder || '').slice(0, 200), options, minSelections, showWhen: q.showWhen ?? null, jumps: q.jumps ?? [] };
  });
  validateQuestionLogic(questions);
  const identity = questions.find(q => q.id === 'mc_username');
  if (!identity || !identity.enabled || !identity.required || identity.type !== 'text') throw new HttpError(400, 'MC 账号题必须保留为启用、必填的单行文本题');
  const s = input.settings;
  if (!s || typeof s.title !== 'string' || !s.title.trim() || s.title.length > 120 || typeof s.open !== 'boolean') throw new HttpError(400, '请填写有效的问卷标题和报名状态');
  const registrationControl = s.registrationControl ?? 'schedule';
  if(!['schedule','paused','closed'].includes(registrationControl))throw new HttpError(400,'报名控制状态无效');
  const registrationDeadline = s.registrationDeadline ?? '';
  if (typeof registrationDeadline !== 'string' || Number.isNaN(deadlineTimestamp(registrationDeadline))) throw new HttpError(400, '请填写有效的报名截止时间（北京时间），或留空');
  const registrationStart = s.registrationStart ?? '';
  if (typeof registrationStart !== 'string' || Number.isNaN(deadlineTimestamp(registrationStart))) throw new HttpError(400, '请填写有效的报名开始时间（北京时间），或留空');
  if (registrationStart && registrationDeadline && deadlineTimestamp(registrationStart) >= deadlineTimestamp(registrationDeadline)) throw new HttpError(400, '截止时间必须晚于报名开始时间');
  const debugMode = s.debugMode ?? false;
  if (typeof debugMode !== 'boolean') throw new HttpError(400, 'Debug 模式设置无效');
  const confirmHours = s.confirmHours === undefined || s.confirmHours === '' ? 24 : Number(s.confirmHours);
  if (!Number.isInteger(confirmHours) || confirmHours < 1 || confirmHours > 168) throw new HttpError(400, '确认时限需为 1–168 之间的整数小时');
  const qqGroupUrl = s.qqGroupUrl ?? '';
  if (typeof qqGroupUrl !== 'string' || qqGroupUrl.length > 1000) throw new HttpError(400, 'QQ群链接格式不正确');
  if (qqGroupUrl) {
    try { const url = new URL(qqGroupUrl); if (url.protocol !== 'https:' || !['qm.qq.com', 'jq.qq.com'].includes(url.hostname) || url.username || url.password) throw new Error(); }
    catch { throw new HttpError(400, '请填写 QQ 提供的 HTTPS 加群邀请链接（qm.qq.com 或 jq.qq.com），或留空'); }
  }
  try { if (!['http:', 'https:'].includes(new URL(s.homeUrl).protocol)) throw new Error(); } catch { throw new HttpError(400, '官网链接必须是完整的 HTTP 或 HTTPS 地址'); }
  if (!Array.isArray(s.events) || s.events.length > 20 || s.events.some(e => !e || typeof e.name !== 'string' || !e.name.trim() || e.name.length > 80 || !Number.isFinite(deadlineTimestamp(e.date)))) throw new HttpError(400, '请填写有效的场次名称与时间（最多 20 场）');
  if (s.open && !s.events.length) throw new HttpError(400, '开放报名前请至少添加一场赛事');
  if (new Set(s.events.map(e => `${e.name.trim()}|${e.date}`)).size !== s.events.length) throw new HttpError(400, '赛事名称与时间不能完全重复');
  return { questions, settings: { title: s.title.trim(), open: s.open, registrationControl, registrationStart, registrationDeadline, confirmHours, debugMode, description: String(s.description || '').slice(0, 1000), homeUrl: s.homeUrl.slice(0, 500), qqGroup: String(s.qqGroup || '').slice(0, 30), qqGroupUrl, events: s.events.map(e => ({ name: e.name, subtitle: String(e.subtitle || '').slice(0, 80), date: e.date })), successMessage: String(s.successMessage || '').slice(0, 1000) } };
}

export function validateQuestionLogic(questions) {
  const ordered = orderedQuestions(questions);
  const positions = new Map(ordered.map((q,i) => [q.id,i]));
  const choiceValue = (q,value) => q.type === 'rating' ? Number.isInteger(value) && value >= 0 && value <= 10 : ['radio','checkbox'].includes(q.type) && q.options.includes(value);
  for (const q of ordered) {
    const condition = q.showWhen;
    if (protectedQuestions.includes(q.id) && (condition || q.jumps?.length)) throw new HttpError(400, 'MC ID 和 QQ 邮箱题必须始终出现，不能设置显示条件或跳转');
    if (condition) {
      const source = ordered.find(s => s.id === condition.questionId);
      if (!source || !source.enabled || positions.get(source.id) >= positions.get(q.id) || !['equals','notEquals'].includes(condition.operator) || !choiceValue(source, condition.value)) throw new HttpError(400, `「${q.title}」的显示条件无效：请选择排在前面的启用题目及有效选项`);
      q.showWhen = { questionId:source.id, operator:condition.operator, value:condition.value };
    }
    if (!Array.isArray(q.jumps) || q.jumps.length > 30) throw new HttpError(400, `「${q.title}」最多支持30条跳转规则`);
    const values = new Set();
    q.jumps = q.jumps.map(rule => {
      if (!rule || !choiceValue(q, rule.value) || values.has(rule.value)) throw new HttpError(400, `「${q.title}」的跳转选项不存在或重复`);
      values.add(rule.value);
      const target = ordered.find(t => t.id === rule.targetId), position = positions.get(q.id);
      const end = rule.targetId === '__submit__' ? ordered.length : positions.get(rule.targetId);
      if (rule.targetId !== '__submit__' && (!target || !target.enabled || end <= position)) throw new HttpError(400, `「${q.title}」只能跳到后面的启用题目`);
      if (ordered.slice(position+1,end).some(t => protectedQuestions.includes(t.id))) throw new HttpError(400, '跳转不能跳过 MC ID 或 QQ 邮箱题');
      return { value:rule.value, targetId:rule.targetId };
    });
  }
}
