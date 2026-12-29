import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { startCompose } from '@ui/app-file/compose.js';
import { problemsOf } from '@ui/app-file/problems.js';
import { isOldFormat, readAppFile, writeAppFile } from '@ui/app-file/read.js';
import type { AppEntry, AppFile } from '@ui/app-file/types.js';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import type { ManifestVersion, Repo, Repos } from '@apps/dashboard/src/pages/settings/model.js';
import { AppCard } from '@apps/dashboard/src/pages/settings/components/Repo/AppCard.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { appOfEntry } from './apps.js';
import { AppsCard } from './AppsCard.js';
import { baseKey, BaseStatus } from './BaseStatus.js';
import { CommandsCard } from './CommandsCard.js';
import { ComposeCard } from './ComposeCard.js';
import { Versions } from './Versions.js';

// How the repo's apps come up (#1586): its manifest, as a form or as JSON.
// The repo's own ronin.app.json is the one used when there is one, and is
// only shown; without it, a person writes the one ronin keeps, with its
// versions.

type Mode = 'form' | 'json';

// What's being written and isn't saved: `raw` is what the JSON box has.
interface Draft {
  mode: Mode;
  file: AppFile;
  raw: string;
  // Whether what's wrong is already shown: not in one just started.
  checked: boolean;
}

// The agents' part of a manifest that has to be written again stays (#1044).
function agentOf(old: string | null): Pick<AppFile, 'agent'> {
  const agent = old === null ? undefined : (JSON.parse(old) as { agent?: unknown }).agent;

  return agent === undefined ? {} : { agent };
}

export function ManifestEditor({ r }: { r: Repo }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const { own, stored, composeFiles: found, ref } = r.manifest;
  const readOnly = own !== null && !isOldFormat(own);
  const text = readOnly ? own : (stored?.text ?? '');
  const saved = readAppFile(text);
  const outdated = !readOnly && stored !== null && isOldFormat(stored.text);
  // The one to write again: ronin's, or the repo's while ronin has none.
  const old = outdated ? stored.text : stored === null && !readOnly ? own : null;

  // Kept while the page is drawn again: another setting of it may be saved
  // with this one half written.
  const [draft, setDraft] = useViewState<Draft | null>(`manifest:${r.repo}`, null);
  const [mode, setMode] = useState<Mode>(saved.file || !text || outdated ? 'form' : 'json');
  const [saving, setSaving] = useState(false);

  const shown: Draft | null = draft ?? (text && !outdated ? { mode, file: saved.file ?? { apps: [] }, raw: text, checked: true } : null);
  const start = () =>
    setDraft({
      mode: 'form',
      file: { ...startCompose(found), install: [{ run: '' }], apps: [{ run: '', url: '' }], ...agentOf(old) },
      raw: '',
      checked: false,
    });

  const post = async (body: Record<string, unknown>) => {
    const [owner, name] = r.repo.split('/');
    await ok(client.api.settings.repos[':owner'][':name'].$post({ param: { owner: owner!, name: name! }, json: body }));
    queryClient.setQueryData(['settings', 'repos'], (await ok(client.api.settings.repos.$get())) as unknown as Repos);
    // Saving another manifest prepares its base.
    void queryClient.invalidateQueries({ queryKey: baseKey(r.repo) });
  };

  // Without drawing the page again, unlike the rest of it: this is what's
  // being edited.
  const send = async (body: Record<string, unknown>, done: string) => {
    try {
      await post(body);
      shell.toast(done);

      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) shell.unauthorized(error.message);
      else shell.toast(`No se guardó. ${(error as Error).message}`);

      return false;
    }
  };

  const revert = async (version: ManifestVersion) => {
    if (await send({ appManifestRevert: version.at }, `Listo: se usa la versión de ${when(version.at)}.`)) setDraft(null);
  };
  // The current one goes with the earlier ones when it's of the old format.
  const versions = readOnly || !stored ? [] : [...(outdated ? [stored] : []), ...(stored.history ?? [])];

  if (!shown)
    return (
      <>
        <div className="aj-card mf-empty">
          <p>
            {old !== null
              ? `El manifiesto ${outdated ? 'guardado' : 'del repositorio'} tiene el formato anterior, que ya no se usa. Hay que escribirlo otra vez: sin eso no hay previews.`
              : 'Falta decir cómo se levantan las aplicaciones: sin eso no hay previews.'}
          </p>
          <button className="btn-s primary" onClick={start}>
            Crear el manifiesto
          </button>
        </div>
        <Versions list={versions} />
      </>
    );

  const read = shown.mode === 'json' ? readAppFile(shown.raw) : { file: shown.file };
  const bad = read.file && shown.checked ? problemsOf(read.file, found) : {};
  const count = Object.keys(bad).length;
  const put = (patch: Partial<Draft>) => setDraft({ ...shown, ...patch });

  const show = (next: Mode) => {
    if (next === shown.mode || !read.file) return;

    setMode(next);
    if (draft) put({ mode: next, file: read.file, ...(next === 'json' ? { raw: writeAppFile(read.file) } : {}) });
  };

  const save = async () => {
    if (!read.file || saving) return;
    if (Object.keys(problemsOf(read.file, found)).length) return put({ checked: true });

    setSaving(true);
    const done = await send({ appManifest: writeAppFile(read.file) }, 'Guardado. La próxima preview lo usa.');
    setSaving(false);
    if (done) {
      setMode(shown.mode);
      setDraft(null);
    }
  };

  const settingsOf = (app: AppEntry) => {
    const known = appOfEntry(app, saved.file, r.apps);

    return known ? <AppCard a={known} r={r} alias={app.alias} save={async (body) => void (await send(body, 'Guardado.'))} /> : null;
  };
  const form = { file: shown.file, found, bad, readOnly, set: (file: AppFile) => put({ file }) };

  return (
    <div className="mf-ed">
      <div className="mf-top">
        <span className="seg" role="group" aria-label="Cómo se edita">
          <button aria-pressed={shown.mode === 'form'} disabled={!read.file} onClick={() => show('form')}>
            Formulario
          </button>
          <button aria-pressed={shown.mode === 'json'} onClick={() => show('json')}>
            JSON
          </button>
        </span>
        {!readOnly && stored && !outdated ? (
          <span className="m">
            {stored.by}, {when(stored.at)}
          </span>
        ) : null}
      </div>
      {readOnly ? (
        <div className="aj-note">
          Se usa el <span className="mono">ronin.app.json</span> del repositorio, en <span className="mono">{ref}</span>. Para cambiarlo, se edita ahí.
        </div>
      ) : null}
      {text && !outdated && saved.file?.commands?.some((command) => command.data) ? <BaseStatus repo={r.repo} /> : null}
      {shown.mode === 'form' ? (
        <div className={readOnly ? 'mf ro' : 'mf'}>
          <fieldset disabled={readOnly}>
            {Object.keys(found).length || shown.file.compose ? <ComposeCard {...form} /> : null}
            <CommandsCard {...form} at="install" />
            <CommandsCard {...form} at="commands" />
          </fieldset>
          <AppsCard {...form} settings={settingsOf} />
        </div>
      ) : (
        <>
          <textarea
            className="mf-json"
            readOnly={readOnly}
            spellCheck={false}
            aria-label="Manifiesto en JSON"
            rows={Math.min(40, Math.max(16, shown.raw.split('\n').length + 1))}
            value={shown.raw}
            onChange={(event) => put({ raw: event.target.value })}
          />
          {read.error ? (
            <p className="bad" role="alert">
              {read.error}
            </p>
          ) : null}
          {count ? (
            <ul className="bad mf-errs" role="alert">
              {Object.entries(bad).map(([at, what]) => (
                <li key={at}>
                  <span className="mono">{at}</span>: {what}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      {draft ? (
        <div className="mf-foot">
          <button className="btn-s primary" disabled={!read.file || count > 0 || saving} onClick={() => void save()}>
            Guardar
          </button>
          <button className="btn-s" onClick={() => setDraft(null)}>
            Cancelar
          </button>
          {count ? <span className="bad">{count === 1 ? 'Hay un campo por corregir' : `Hay ${count} campos por corregir`}</span> : null}
        </div>
      ) : null}
      <Versions list={versions} revert={(version) => void revert(version)} />
    </div>
  );
}
