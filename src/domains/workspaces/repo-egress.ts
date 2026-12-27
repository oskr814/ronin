import { allowedHost, MAX_EGRESS_HOSTS } from '@platform/agents/egress/hosts.js';
import { SettingsError } from './settings.js';

// The sites a repo's agents may go out to (platform/agents/egress/), as an
// admin leaves them in its page (the whole list each time), and whether the
// others are turned down.
export function applyEgressChange(
  raw: Record<string, unknown>,
  body: Record<string, unknown>,
  changes: Array<{ what: string; from: string; to: string }>,
): void {
  if (body.egressBlock !== undefined) {
    if (typeof body.egressBlock !== 'boolean') throw new SettingsError('Bloquear los sitios no permitidos: es sí o no.');
    const before = raw.egressBlock === true;
    if (body.egressBlock) raw.egressBlock = true;
    else delete raw.egressBlock;

    const label = (on: boolean) => (on ? 'se bloquean' : 'solo se avisa');
    if (before !== body.egressBlock) changes.push({ what: 'sitios no permitidos', from: label(before), to: label(body.egressBlock) });
  }

  if (body.egressHosts === undefined) return;
  if (!Array.isArray(body.egressHosts) || body.egressHosts.some((h) => typeof h !== 'string')) throw new SettingsError('Los sitios permitidos son una lista.');

  const hosts = (body.egressHosts as string[]).map((given) => {
    const host = allowedHost(given);
    if (!host)
      throw new SettingsError(`«${given.trim()}» no es un sitio: va solo su nombre, sin https:// ni ruta. Por ejemplo, docs.example.com o *.example.com.`);

    return host;
  });
  const next = [...new Set(hosts)].sort();
  if (next.length > MAX_EGRESS_HOSTS) throw new SettingsError(`Los sitios permitidos de un repositorio son hasta ${MAX_EGRESS_HOSTS}.`);

  const before = (raw.egressHosts as string[] | undefined) ?? [];
  if (next.length) raw.egressHosts = next;
  else delete raw.egressHosts;

  const label = (list: string[]) => list.join(', ') || 'ninguno';
  if (label(before) !== label(next)) changes.push({ what: 'sitios permitidos', from: label(before), to: label(next) });
}
