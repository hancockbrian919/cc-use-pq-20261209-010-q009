export class RuleError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function requireFact(condition, code, message, status) {
  if (!condition) throw new RuleError(code, message, status);
}

export function integer(value, minimum, maximum, label) {
  requireFact(Number.isSafeInteger(value) && value >= minimum && value <= maximum,
    'number', label + '须为 ' + minimum + ' 到 ' + maximum + ' 的整数');
  return value;
}

export function object(value, label) {
  requireFact(value && Object.getPrototypeOf(value) === Object.prototype, 'object', label + '须为对象');
  return value;
}

export function word(value, label, limit = 160) {
  requireFact(typeof value === 'string' && value.trim() && value.trim().length <= limit,
    'text', label + '缺少有效内容');
  return value.trim();
}

export function identifier(value, label) {
  requireFact(typeof value === 'string' && /^[A-Z0-9][A-Z0-9-]{0,63}$/.test(value),
    'identity', label + '编号无效');
  return value;
}

export function lookup(table, key, label) {
  requireFact(typeof key === 'string' && Object.hasOwn(table, key), 'missing', label + '不存在', 404);
  return table[key];
}

export function list(value, label, length, validate) {
  requireFact(Array.isArray(value) && value.length === length, 'length',
    label + '应含 ' + length + ' 项');
  return Array.from(value, validate);
}

export function total(series) {
  return series.reduce((sum, number) => sum + number, 0);
}

export function unique(items, label) {
  requireFact(new Set(items).size === items.length, 'duplicate', label + '有重复项');
}
