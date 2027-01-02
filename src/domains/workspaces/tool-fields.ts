import { MAX_PATHS, readablePath } from '@platform/tools/api.js';
import type { ToolAuth, ToolKindId } from '@platform/tools/kind.js';
import { SettingsError } from './settings.js';

// What an admin types of a tool (#1670), checked one by one: what's wrong is
// said, never the credential.

export const NAMES: Record<ToolKindId, string | null> = {
  sentry: 'Sentry',
  sonarqube: 'SonarQube',
  grafana: 'Grafana',
  tsuga: 'Tsuga',
  jenkins: 'Jenkins',
  api: null,
};
const MAX_NAME = 60;
const MAX_PURPOSE = 500;
const MAX_CREDENTIAL = 4_000;

export interface ToolFields {
  kind: ToolKindId;
  name: string;
  baseUrl: string;
  purpose: string | null;
  paths: string[];
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function baseUrlOf(typed: string): string {
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    throw new SettingsError('Esa URL no sirve: va completa, como https://jenkins.example.com.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SettingsError('Esa URL no sirve: va con https:// o http://.');
  if (url.username || url.password) throw new SettingsError('La URL va sin usuario ni contraseña: la credencial tiene su campo.');
  if (url.search || url.hash) throw new SettingsError('La URL va sin parámetros: solo la dirección del servidor.');

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function fieldsOf(body: Record<string, unknown>): ToolFields {
  const kind = text(body.kind) as ToolKindId;
  if (!Object.hasOwn(NAMES, kind)) throw new SettingsError('No se puede conectar ese tipo de herramienta.');
  const name = text(body.name) || NAMES[kind] || '';
  if (!name) throw new SettingsError('Falta el nombre de la herramienta.');
  if (name.length > MAX_NAME) throw new SettingsError(`El nombre va hasta ${MAX_NAME} caracteres.`);
  const url = text(body.url);
  if (!url) throw new SettingsError('Falta la URL.');
  const fields = { kind, name, baseUrl: baseUrlOf(url) };
  if (kind !== 'api') return { ...fields, purpose: null, paths: [] };

  const purpose = text(body.purpose).replace(/\s+/g, ' ');
  if (!purpose) throw new SettingsError('Falta decir para qué sirve: es lo que lee el agente para saber cuándo usarla.');
  if (purpose.length > MAX_PURPOSE) throw new SettingsError(`Para qué sirve va hasta ${MAX_PURPOSE} caracteres.`);

  return { ...fields, purpose, paths: pathsOf(body.paths) };
}

function pathsOf(given: unknown): string[] {
  const typed = Array.isArray(given) ? given.map(text).filter(Boolean) : [];
  if (!typed.length) throw new SettingsError('Falta al menos una ruta que se pueda consultar.');
  if (typed.length > MAX_PATHS) throw new SettingsError(`Las rutas son hasta ${MAX_PATHS}.`);

  return [
    ...new Set(
      typed.map((one) => {
        const path = readablePath(one);
        if (!path) throw new SettingsError(`«${one.slice(0, 80)}» no es una ruta que sirva: empieza con / y va sin parámetros, como /v1/logs/*.`);

        return path;
      }),
    ),
  ];
}

// Headers that say where a request goes or how it's read: never one to sign in with.
const NOT_TO_SIGN = /^(host|connection|content-.*|transfer-encoding|te|upgrade|expect|accept.*|user-agent|proxy-.*)$/i;

export function authOf(kind: ToolKindId, body: Record<string, unknown>): ToolAuth {
  const type = kind === 'jenkins' ? 'basic' : kind === 'api' ? text(body.auth) || 'bearer' : 'bearer';
  if (type === 'bearer') return { type };
  if (type === 'basic') {
    const user = text(body.user);
    if (!user) throw new SettingsError('Falta el usuario.');
    if (user.length > 200 || /[:\u0000-\u001f]/.test(user)) throw new SettingsError('Ese usuario no sirve.');

    return { type, user };
  }
  if (type === 'header') {
    const header = text(body.header);
    if (!header) throw new SettingsError('Falta el nombre del encabezado.');
    if (!/^[A-Za-z0-9-]{1,80}$/.test(header) || NOT_TO_SIGN.test(header)) throw new SettingsError('Ese encabezado no sirve para autenticarse.');

    return { type, header };
  }

  throw new SettingsError('Una herramienta se autentica con un token, con usuario y token, o con un encabezado.');
}

export function credentialOf(body: Record<string, unknown>): string {
  const credential = text(body.credential);
  if (!credential) throw new SettingsError('Falta la credencial.');
  if (credential.length > MAX_CREDENTIAL || !/^[\u0021-\u007e]+( [\u0021-\u007e]+)*$/.test(credential))
    throw new SettingsError('Esa credencial no sirve: va en una sola línea.');

  return credential;
}

// Its page's address, and the ones of those not connected yet: not for another API.
const RESERVED = ['otra', ...Object.keys(NAMES)];

// How the agent names it: short, and not one the workspace already has.
export function slugFor(kind: ToolKindId, name: string, used: readonly string[]): string {
  const taken = kind === 'api' ? [...used, ...RESERVED] : used;
  const base =
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'api';
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!taken.includes(slug)) return slug;
  }
}
