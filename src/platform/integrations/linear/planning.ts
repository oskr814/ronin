import type { Person, Planning } from '../contract/issues.js';
import type { LinearClient } from './client.js';
import { Q, type LinearPlanningNodes } from './queries.js';

// A Linear team as the contract plans with it (contract/issues.ts), and one of its people alone.

// A project's summary in the planning a meeting reads.
const DESCRIPTION_MAX = 300;

export function planningOf(team: LinearPlanningNodes): Planning {
  return {
    projects: team.projects.nodes
      .map((p) => {
        const description = p.description?.replace(/\s+/g, ' ').trim();
        return {
          id: p.id,
          name: p.name,
          status: p.status?.name ?? '',
          statusType: p.status?.type ?? '',
          ...(description ? { description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description } : {}),
          ...(p.lead ? { lead: p.lead.name } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    cycles: team.cycles.nodes
      .map((c) => ({ id: c.id, number: c.number, ...(c.name ? { name: c.name } : {}), startsAt: c.startsAt, endsAt: c.endsAt, current: c.isActive }))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    people: team.members.nodes.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name })),
  };
}

export async function linearMember(client: LinearClient, teamId: string, id: string): Promise<Person | null> {
  const data = await client.request<{ team: Pick<LinearPlanningNodes, 'members'> | null }>('RoninMember', Q.member, { team: teamId, id });
  const member = data.team?.members.nodes.find((m) => m.id === id && m.active);

  return member ? { id: member.id, name: member.name } : null;
}
