import { ValidateBy, ValidationOptions } from 'class-validator';

/** True for a real day written 'YYYY-MM-DD' (2026-02-31 and 2026-W05 are not). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value && !value.startsWith('0000');
}

export function IsCalendarDate(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy({
    name: 'isCalendarDate',
    validator: { validate: isCalendarDate, defaultMessage: (args) => `${args?.property} must be a real date, YYYY-MM-DD` },
  }, options);
}
