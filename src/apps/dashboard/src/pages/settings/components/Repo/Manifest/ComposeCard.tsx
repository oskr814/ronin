import { broughtBy, composeFileNames, composeFileOf, standardFile } from '@ui/app-file/compose.js';
import { HEALTHCHECK, type ComposeService } from '@ui/app-file/types.js';
import { FormCard, type FormProps } from './fields.js';

const NONE = 'sin-servicios';

function automatic(check: string | null): string {
  if (check === HEALTHCHECK) return 'Automático: el healthcheck del compose';

  return check ? `Automático: ${check}` : 'Sin comprobar: basta con que arranque';
}

// The services the apps need: the repo's compose file, and which of its
// services. Without choosing, all of them.
export function ComposeCard({ file, found, bad, set }: FormProps) {
  const current = file.compose ? composeFileOf(file, found) : NONE;
  const names = composeFileNames(found);
  const services = found[current] ?? [];
  const chosen: ComposeService[] = file.compose?.services ?? services.map(({ name }) => ({ name }));
  const missing = chosen.filter((s) => !services.some((f) => f.name === s.name));
  const put = (next: ComposeService[]) => set({ ...file, compose: { ...file.compose, services: next } });

  const pick = (name: string) => {
    if (name === NONE) {
      // Without services there's no base data, so no command loads it.
      const { compose: _, ...rest } = file;
      return set({ ...rest, ...(file.commands ? { commands: file.commands.map(({ data: _data, ...command }) => command) } : {}) });
    }

    const kept = (file.compose?.services ?? []).filter((s) => found[name]?.some((f) => f.name === s.name));
    set({ ...file, compose: { ...(name === standardFile(found) ? {} : { file: name }), ...(kept.length ? { services: kept } : {}) } });
  };

  return (
    <FormCard title="Compose" lead="Los servicios de los que dependen las aplicaciones, como la base.">
      <div className="mf-body">
        <label className="mf-f">
          <span>Archivo</span>
          <select className="aj-in mono" value={current} aria-invalid={Boolean(bad['compose.file'])} onChange={(event) => pick(event.target.value)}>
            {current ? null : <option value="">Elegir</option>}
            <option value={NONE}>Sin servicios</option>
            {current && current !== NONE && !names.includes(current) ? <option value={current}>{current}</option> : null}
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {bad['compose.file'] ? <small className="bad">{bad['compose.file']}</small> : null}
        </label>
        {services.length > 0 || missing.length > 0 ? (
          <>
            <div className="mf-svch" aria-hidden="true">
              <span>Servicios</span>
              <span>Cómo se sabe que está listo</span>
            </div>
            <ul className="mf-svc">
              {services.map(({ name, image, check }) => {
                const mine = chosen.find((s) => s.name === name);
                const also = mine ? broughtBy(name, current, found).filter((other) => !chosen.some((s) => s.name === other)) : [];

                return (
                  <li key={name}>
                    <div>
                      <label className="mf-check">
                        <input
                          type="checkbox"
                          checked={Boolean(mine)}
                          onChange={() => put(mine ? chosen.filter((s) => s.name !== name) : [...chosen, { name }])}
                        />
                        <b className="mono">{name}</b>
                        <span className="m">{image}</span>
                      </label>
                      {also.length ? <small className="m also">También levanta {also.join(', ')}</small> : null}
                    </div>
                    {mine ? (
                      <input
                        className="aj-in mono"
                        aria-label={`Comando que dice si ${name} está listo`}
                        placeholder={automatic(check)}
                        spellCheck={false}
                        value={mine.ready ?? ''}
                        onChange={({ target }) => put(chosen.map((s) => (s.name === name ? { name, ...(target.value ? { ready: target.value } : {}) } : s)))}
                      />
                    ) : null}
                  </li>
                );
              })}
              {missing.map(({ name }) => (
                <li key={name}>
                  <label className="mf-check">
                    <input type="checkbox" checked onChange={() => put(chosen.filter((s) => s.name !== name))} />
                    <b className="mono">{name}</b>
                  </label>
                  <small className="bad">No está en el compose.</small>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </FormCard>
  );
}
