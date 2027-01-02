import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { onCommit, Row, Sec, Switch, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { isKnown, KNOWN } from './catalog.js';
import { useReload, type Tool } from './query.js';

// What each of the workspace's repositories has of a tool (#1670): where its
// agents look first. When it's asked by repositories, the only thing they may ask.

function leadOf(one: string | undefined, limited: boolean): string {
  if (!one) return 'Quien ve alguno de estos puede consultar todas sus rutas.';

  return limited
    ? `Qué ${one} le toca a cada uno: desde ahí no se consulta nada más.`
    : `Qué ${one} mira primero el agente en cada uno. Puede consultar lo demás si le sirve.`;
}

export function Repos({ slug, tool, repos, options }: { slug: string; tool: Tool; repos: string[]; options: string[] }) {
  const shell = useShell();
  const change = useChange();
  const reload = useReload(slug);
  const resource = isKnown(tool.kind) ? KNOWN[tool.kind].resource : undefined;
  const chosen = new Map(tool.repos.map((r) => [r.repo, r.resource]));

  const limited = tool.access === 'repos';
  // Of an API without resources there is nothing to say of each one.
  if (!resource && !limited) return null;

  const save = (repo: string, next: string | null) =>
    change(async () => {
      const after = new Map(chosen);
      if (next === null) after.delete(repo);
      else after.set(repo, next);
      const json = { repos: [...after].map(([one, at]) => ({ repo: one, resource: at })) };
      await ok(client.api.settings.workspaces[':slug'].tools[':id'].repos.$post({ param: { slug, id: tool.id }, json }));
      await reload();
      shell.toast('Guardado: vale desde la próxima consulta.');
    });

  const control = (repo: string) => {
    const now = chosen.get(repo);
    if (!resource)
      return <Switch on={now !== undefined} label={`Usar ${tool.name} en ${repo}`} onToggle={() => void save(repo, now === undefined ? '' : null)} />;

    const label = `${resource.the} de ${repo}`;
    // Nothing to choose from: the credential may not list them, and it's written.
    if (!options.length)
      return (
        <input
          key={now ?? ''}
          className="aj-in mono"
          aria-label={label}
          placeholder={resource.example}
          defaultValue={now ?? ''}
          ref={onCommit((el) => void save(repo, el.value.trim() || null))}
        />
      );

    return (
      <select className="aj-in" aria-label={label} value={now ?? ''} onChange={(event) => void save(repo, event.target.value || null)}>
        <option value="">{limited ? 'No la usa' : 'Sin elegir'}</option>
        {[...new Set([...(now ? [now] : []), ...options])].map((one) => (
          <option key={one}>{one}</option>
        ))}
      </select>
    );
  };

  return (
    <Sec title="Repositorios" lead={leadOf(resource?.one, limited)}>
      {repos.length ? (
        repos.map((repo) => <Row key={repo} label={repo.split('/')[1]} ctl={control(repo)} />)
      ) : (
        <Row label="Sin repositorios" desc="Este workspace todavía no tiene ninguno." />
      )}
    </Sec>
  );
}
