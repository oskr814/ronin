import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { JiraScope } from '@apps/dashboard/src/pages/settings/model.js';
import { PickByName, type NamedOption } from './PickByName.js';
import { queryOf } from './query.js';

type Team = { id: string; name: string };

// Two teams can have the same name: then each says a piece of its id.
const optionsOf = (teams: Team[]): NamedOption[] =>
  teams.map((t) => ({ id: t.id, label: teams.some((x) => x !== t && x.name === t.name) ? `${t.name} (${t.id.slice(0, 8)})` : t.name }));

// The workspace's Atlassian team, optional: whose people Perfil offers. Its
// list is read on its own, so the page doesn't wait for it.
export function JiraTeam({ workspace, scope, onChoose }: { workspace: string | null; scope: JiraScope; onChoose: (id: string | null) => void }) {
  const teams = useQuery({
    queryKey: ['settings', 'jira-teams', scope.connectionId],
    queryFn: async () => ((await ok(client.api.settings.integrations.jira.teams.$get(queryOf(workspace)))) as { teams: Team[] }).teams,
    staleTime: 5 * 60_000,
  });
  const { team } = scope;
  // The one chosen, also while the list isn't there.
  const known = team && !teams.data?.some((t) => t.id === team.id) ? [team, ...(teams.data ?? [])] : (teams.data ?? []);

  const says = teams.isFetching ? (
    'Leyendo los equipos…'
  ) : teams.error ? (
    <span className="bad">No se pudieron leer los equipos: {teams.error.message}. Puede que la cuenta del token no tenga acceso a ellos.</span>
  ) : !known.length ? (
    'El sitio no tiene equipos.'
  ) : null;

  return (
    <Sec
      title="Equipo"
      lead="Opcional. Con un equipo de Atlassian, cada persona elige quién es en Perfil entre sus integrantes. Sin equipo, se busca por nombre en JIRA."
    >
      <Row
        label="Equipo"
        desc={says}
        ctl={
          <span className="aj-ctl-row">
            {teams.error && !teams.isFetching ? (
              <button type="button" className="btn-s" onClick={() => void teams.refetch()}>
                Volver a intentar
              </button>
            ) : known.length ? (
              <PickByName
                options={optionsOf(known)}
                value={team?.id ?? null}
                label="Equipo de Atlassian"
                placeholder="Nombre del equipo"
                mark="data-intjirateam"
                onChoose={onChoose}
              />
            ) : null}
            {team ? (
              <button type="button" className="btn-s" onClick={() => onChoose(null)}>
                Quitar el equipo
              </button>
            ) : null}
          </span>
        }
      />
    </Sec>
  );
}
