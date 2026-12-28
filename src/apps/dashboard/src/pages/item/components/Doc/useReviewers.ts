import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useSession, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam, type ItemPage } from '@apps/dashboard/src/pages/item/model.js';
import { names as listed } from '@apps/dashboard/src/pages/reviews/model.js';
import { askLabel, changeReviewers, firstChoice, has, isTeam, proposed, reviewingIn, shown, useChangingReviewers, useChoices } from './reviewer-picker.js';

// Choosing a pull request's reviewers on its card: asking for the first
// review, right there when it has none, or changing them, from Acciones.
// Just asked, it can be undone.

export function useReviewers(v: ItemPage, { missing }: { missing: boolean }) {
  const shell = useShell();
  const session = useSession();
  const { reviews } = useSnapshot();
  const pr = v.detail!.data!.pr!;
  const id = v.item.id;
  const changing = useChangingReviewers(id);
  // What the person pressed, over what's chosen from the start.
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<string[]>([]);
  const [undo, setUndo] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const may = Boolean(reviews) && !pr.isDraft && session.can(v.item.repo, 'acciones');
  const on = may && (missing || changing);
  const choices = useChoices(id, '', on).data;

  const waiting = (pr.reviewers ?? []).filter((r) => r.state === 'waiting' && !r.team).map((r) => r.name);
  const said = (pr.reviewers ?? []).filter((r) => r.state !== 'waiting').map((r) => r.name);
  const loads = reviews?.loads ?? {};
  const knows = choices?.knows ?? [];
  const suggested = proposed({
    knows,
    reviewing: reviewingIn(reviews, v.item.repo),
    team: choices?.team,
    loads,
    not: [pr.author, session.me ?? '', ...waiting, ...said],
  });
  const names = [...waiting, ...suggested, ...added.filter((name) => !has([...waiting, ...suggested], name))];
  const start = waiting.length ? waiting : firstChoice(knows, suggested, loads);
  const chosen = names.filter((name) => pressed[name] ?? has(start, name));
  const ask = chosen.filter((name) => !has(waiting, name));
  const drop = waiting.filter((name) => !has(chosen, name));
  // With nobody else in the repository, there's nobody to ask.
  const somebody = names.length > 0 || (choices?.people ?? []).some((name) => !has([session.me ?? ''], name));

  const reset = () => {
    setPressed({});
    setAdded([]);
    changeReviewers(id, false);
  };

  const put = async (change: { ask: string[]; drop: string[] }, done: string): Promise<boolean> => {
    setSending(true);
    try {
      await ok(client.api.items[':id'].decision.$post({ param: itemParam(id), json: { decision: 'reviewers', ...change } }));
      shell.toast(done);
      await v.files.reread();

      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
      else shell.toast(`No se pudieron cambiar los revisores: ${(e as Error).message}`);

      return false;
    } finally {
      setSending(false);
    }
  };

  return {
    on: on && (somebody || changing),
    changing,
    title: waiting.length ? 'Cambiar revisores' : missing ? 'Falta pedir review' : 'Pedir review',
    sending,
    names,
    chosen,
    label: changing && waiting.length ? 'Guardar' : askLabel(chosen),
    ready: ask.length + drop.length > 0,
    undoable: undo.length > 0 && undo.every((name) => isTeam(name) || has(waiting, name)),
    toggle(name: string) {
      if (!has(names, name)) setAdded([...added, name]);
      setPressed({ ...pressed, [name]: !has(chosen, name) });
    },
    cancel: reset,
    async send() {
      const done = drop.length ? 'Se cambiaron los revisores.' : `Se pidió la review a ${listed(ask.map(shown))}.`;
      if (!(await put({ ask, drop }, done))) return;

      setUndo(drop.length ? [] : ask);
      reset();
    },
    async takeBack() {
      if (await put({ ask: [], drop: undo }, `Ya no se espera la review de ${listed(undo.map(shown))}.`)) setUndo([]);
    },
  };
}
