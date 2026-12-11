import assert from "node:assert/strict";

export function asArray(value) {
  return Array.isArray(value) ? value : [];
}

export function positiveInteger(value, label) {
  const parsed = Number(value);
  assert.ok(Number.isInteger(parsed) && parsed > 0, `${label} must be a positive integer`);
  return parsed;
}

export async function withCoreJourneyCode(code, operation) {
  try {
    return await operation();
  } catch (error) {
    error.coreJourneyCode ||= code;
    throw error;
  }
}
