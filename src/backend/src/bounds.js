import { fail } from './errors.js';

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDate(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function assertIsoDate(value, code, label) {
  if (!isIsoDate(value)) fail(400, code, `${label}无效，需为 YYYY-MM-DD 格式的有效日期`);
  return value;
}

export function assertNumberInRange(value, { min, max, code, label, integer = false }) {
  let numeric;
  if (typeof value === 'number') numeric = value;
  else if (typeof value === 'string' && value.trim() !== '') numeric = Number(value);
  else numeric = Number.NaN;
  if (!Number.isFinite(numeric) || (integer && !Number.isInteger(numeric)) || numeric < min || numeric > max) {
    fail(400, code, `${label}必须是 ${min} 到 ${max} 之间的${integer ? '整数' : '数值'}`);
  }
  return numeric;
}
