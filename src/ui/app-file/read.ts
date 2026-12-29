import { brokenLine } from './json-error.js';
import type { AppFile } from './types.js';

// The text of an app file as an AppFile, or why it isn't one. Only its
// shape: what's wrong inside a field, which the form shows next to it, is
// problems.ts's.
export type ReadResult = { file: AppFile; error?: undefined } | { file?: undefined; error: string };

type Fields = Record<string, 'text' | 'texts' | 'yes-no' | 'any'>;

const COMMAND: Fields = { run: 'text', group: 'text', data: 'yes-no' };
const INSTALL: Fields = { run: 'text', group: 'text' };
const SERVICE: Fields = { name: 'text', ready: 'text' };
const APP: Fields = { run: 'text', url: 'text', alias: 'text', path: 'text', needs: 'texts' };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function unknownField(value: Record<string, unknown>, known: string[], where: string): string | null {
  const extra = Object.keys(value).find((key) => !known.includes(key));

  return extra === undefined ? null : `«${extra}» no es un campo de ${where}. Los que hay: ${known.join(', ')}.`;
}

function badItem(value: unknown, fields: Fields, where: string): string | null {
  if (!isObject(value)) return `${where} tiene que ser un objeto.`;

  const extra = unknownField(value, Object.keys(fields), where);
  if (extra) return extra;

  for (const [key, type] of Object.entries(fields)) {
    if (value[key] === undefined || type === 'any') continue;
    if (type === 'text' && typeof value[key] !== 'string') return `${where}.${key} tiene que ser un texto.`;
    if (type === 'texts' && !(Array.isArray(value[key]) && value[key].every((v) => typeof v === 'string')))
      return `${where}.${key} tiene que ser una lista de textos.`;
    if (type === 'yes-no' && typeof value[key] !== 'boolean') return `${where}.${key} tiene que ser true o false.`;
  }

  return null;
}

function badList(value: unknown, fields: Fields, where: string): string | null {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return `${where} tiene que ser una lista.`;

  for (const [i, item] of value.entries()) {
    const bad = badItem(item, fields, `${where}[${i}]`);
    if (bad) return bad;
  }

  return null;
}

function badCompose(value: unknown): string | null {
  if (value === undefined) return null;

  if (!isObject(value)) return 'compose tiene que ser un objeto.';
  if (value.file !== undefined && typeof value.file !== 'string') return 'compose.file tiene que ser un texto.';

  return unknownField(value, ['file', 'services'], 'compose') ?? badList(value.services, SERVICE, 'compose.services');
}

// Whether it's one written before this format, when `apps` was an object
// with each app's steps.
export function isOldFormat(raw: string): boolean {
  try {
    const parsed: unknown = JSON.parse(raw);

    return isObject(parsed) && isObject(parsed.apps);
  } catch {
    return false;
  }
}

export function readAppFile(raw: string): ReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: `No es un JSON válido: hay un error en la línea ${brokenLine(raw)}.` };
  }

  // tone: keep (a field of the manifest)
  if (!isObject(parsed)) return { error: 'Tiene que ser un objeto con apps.' };
  // tone: keep (a field of the manifest)
  if (isOldFormat(raw)) return { error: 'Tiene el formato anterior, que ya no se usa: hay que escribirlo otra vez con compose, install, commands y apps.' };
  // tone: keep (a field of the manifest)
  if (parsed.apps === undefined && parsed.agent === undefined) return { error: 'Falta apps, con al menos una aplicación.' };

  const error =
    unknownField(parsed, ['compose', 'install', 'commands', 'apps', 'agent'], 'este archivo') ??
    badCompose(parsed.compose) ??
    badList(parsed.install, INSTALL, 'install') ??
    badList(parsed.commands, COMMAND, 'commands') ??
    badList(parsed.apps, APP, 'apps');
  if (error) return { error };

  return { file: { ...parsed, apps: parsed.apps ?? [] } as unknown as AppFile };
}

export const writeAppFile = (file: AppFile) => `${JSON.stringify(file, null, 2)}\n`;

// Whether it says how the apps come up: one of the format before doesn't
// count, nor one that only has `agent` (#1044). One that can't be read does,
// for its error to be seen.
export const bringsApps = (raw: string): boolean => !isOldFormat(raw) && readAppFile(raw).file?.apps.length !== 0;
