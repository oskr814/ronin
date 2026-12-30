import { typeChoicesOf, type TypeChoices } from '@platform/integrations/contract/shown.js';
import { stateMapOf, type StateMap } from '@platform/integrations/contract/states.js';

// What a connection's `config` says (jsonb, written by Ajustes or by hand):
// each value, only when it's of its type.

export function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : undefined;
}

export function booleanOf(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function stringsOf(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined;
}

export function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// What Ajustes sets of a tracker's connection (`config.issues`): the states
// mapped (#1022), and how its types are listed (#1615).
export function listSettingsOf(issues: unknown): { states?: StateMap; types?: TypeChoices } {
  const conf = objectOf(issues);
  const states = stateMapOf(conf.states);
  const types = typeChoicesOf(conf.types);

  return { ...(states ? { states } : {}), ...(Object.keys(types).length ? { types } : {}) };
}
