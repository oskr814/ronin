import { can } from '@domains/access/team.js';
import type { Access } from '@domains/access/types.js';
import type { Meeting } from '@domains/meetings/types.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { sees } from '@domains/access/access.js';
import { pathOf } from '@apps/api/dashboard/chat/attention.js';
import type { ItemEnds } from '@apps/api/dashboard/items/news.js';
import { teamTurn } from '@apps/api/dashboard/requests/rows.js';
import { blockText, shortRepo } from './text.js';
import type { Found } from './found.js';

// What waits for anyone of the team (#1197), for who wants to hear it.

export const othersOf = (ends: ItemEnds[]): Found[] =>
  ends.flatMap(({ item, others }) =>
    others
      ? [
          {
            kind: 'others' as const,
            key: `others:${item.id}:${others.at}`,
            at: others.at,
            repo: item.repo,
            title: `Se bloqueó: ${item.title}`,
            body: blockText(item),
            path: pathOf(item),
            tag: item.id,
          },
        ]
      : [],
  );

export async function requestsOf(access: Access, requests: PortalRequest[]): Promise<Found[]> {
  const found: Found[] = [];
  for (const request of requests) {
    if (!(await teamTurn(access, request))) continue;
    const replied = request.personReplied;
    found.push({
      kind: 'request',
      // Once for each time it's the team's turn.
      key: `request:${request.number}:${replied ?? request.status}`,
      at: replied ?? request.updatedAt,
      repo: request.repo,
      title: `${replied ? 'Respondieron en un pedido' : 'Un pedido espera al equipo'}: ${request.title}`,
      body: `P-${request.number} · ${shortRepo(request.repo)}`,
      path: `/pedidos/${request.number}`,
      tag: `request:${request.number}`,
    });
  }

  return found;
}

export const meetingsOf = (access: Access, meetings: Meeting[]): Found[] =>
  meetings
    .filter((meeting) => meeting.status === 'review' && sees(access, meeting.repo) && can(access, meeting.repo, 'aprobar'))
    .map((meeting) => ({
      kind: 'meeting' as const,
      key: `meeting:${meeting.number}`,
      at: meeting.updatedAt,
      repo: meeting.repo,
      title: `Propuestas por revisar: ${meeting.title}`,
      body: `R-${meeting.number} · ${shortRepo(meeting.repo)}`,
      path: `/reuniones/${meeting.number}`,
      tag: `meeting:${meeting.number}`,
    }));
