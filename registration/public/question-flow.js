 
export const sectionOrder = ['basic', 'preferences', 'skills', 'confirm'];
export const protectedQuestions = ['mc_username', 'contact_email'];
export function orderedQuestions(questions) {
  return sectionOrder.flatMap(section => questions.filter(q => q.section === section));
}
export function validChoice(question, value) {
  if (question?.type === 'radio') return typeof value === 'string' && question.options.includes(value);
  if (question?.type === 'checkbox') return Array.isArray(value) && value.length > 0 && value.every(v => question.options.includes(v)) && new Set(value).size === value.length;
  return question?.type === 'rating' && Number.isInteger(value) && value >= 0 && value <= 10;
}
export function matchesCondition(condition, source, value) {
  if (!validChoice(source, value)) return false;
  const matches = source.type === 'checkbox' ? value.includes(condition.value) : value === condition.value;
  return condition.operator === 'notEquals' ? !matches : matches;
}
export function resolveQuestions(questions, answers = {}) {
  const ordered = orderedQuestions(questions).filter(q => q.enabled);
  const active = [], clean = Object.create(null), visited = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const question = ordered[i], condition = question.showWhen;
    if (condition && !matchesCondition(condition, visited.get(condition.questionId), clean[condition.questionId])) continue;
    active.push(question); visited.set(question.id, question);
    if (Object.hasOwn(answers, question.id)) clean[question.id] = answers[question.id];
    const jump = (question.jumps || []).find(rule => matchesCondition({ value: rule.value, operator: 'equals' }, question, clean[question.id]));
    if (!jump) continue;
    if (jump.targetId === '__submit__') break;
    const target = ordered.findIndex(q => q.id === jump.targetId);
    if (target > i) i = target - 1;
  }
  return { questions: active, answers: clean };
}
