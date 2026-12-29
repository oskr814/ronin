import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// The base its previews start from (#1586), over the form: being prepared,
// ready, or what failed and at which step.

const EVERY_MS = 3_000;
export const baseKey = (repo: string) => ['settings', 'repos', repo, 'base-data'];
const paramOf = (repo: string) => {
  const [owner, name] = repo.split('/');

  return { param: { owner: owner!, name: name! } };
};
const routeOf = () => client.api.settings.repos[':owner'][':name']['base-data'];

export function BaseStatus({ repo }: { repo: string }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const { data } = useQuery({
    queryKey: baseKey(repo),
    queryFn: async () => ok(routeOf().$get(paramOf(repo))),
    refetchInterval: (q) => (q.state.data?.base?.status === 'building' ? EVERY_MS : false),
  });
  if (!data) return null;
  if (!data.previews) return <div className="aj-note">Las previews están apagadas: la base no se prepara. Se encienden en General → Experimental.</div>;

  const prepare = async () => {
    setAsking(true);
    try {
      await ok(routeOf().$post(paramOf(repo)));
      await queryClient.invalidateQueries({ queryKey: baseKey(repo) });
    } catch (error) {
      shell.toast(`No se pudo pedir. ${(error as Error).message}`);
    } finally {
      setAsking(false);
    }
  };
  const { base } = data;
  const [first, ...rest] = (base?.error ?? '').split('\n');
  const output = rest.join('\n').trim();
  const building = base?.status === 'building';
  const failed = base?.status === 'failed';
  const copy = base?.copy;

  return (
    <div className={failed ? 'aj-note warn mf-base' : 'aj-note mf-base'} role="status">
      <div>
        {building ? (
          <>
            <Dot cls="live" /> Preparando la base con la rama principal. Pedida el {when(base.startedAt)}.
          </>
        ) : failed ? (
          <>No se pudo preparar la base: {first?.replace(/\.$/, '')}.</>
        ) : copy ? (
          <>
            Base lista, con la rama principal en <span className="mono">{copy.sha.slice(0, 7)}</span>, {when(copy.at)}.
          </>
        ) : (
          <>La base no está preparada: la primera preview la carga.</>
        )}
        {copy && (building || failed) ? <> Mientras tanto, las previews usan la anterior, del {when(copy.at)}.</> : null}
        {failed && output ? (
          <details>
            <summary>Ver la salida</summary>
            <pre>{output}</pre>
          </details>
        ) : null}
      </div>
      {building ? null : (
        <button className="btn-s" disabled={asking} onClick={() => void prepare()}>
          {failed ? 'Volver a intentar' : copy ? 'Actualizar' : 'Preparar'}
        </button>
      )}
    </div>
  );
}
