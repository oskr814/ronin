import { Glyph } from '@ui/components/Glyph.js';
import { MultiSelect } from '@ui/components/MultiSelect.js';
import { neededBy, withNeeds, type Needing } from '@ui/app-file/needs.js';

// `why`: why it's marked from the start, what the pull request changes of it.
type Choice = Needing & { why?: string };

const list = (names: string[]) => new Intl.ListFormat('es', { type: 'conjunction' }).format(names);

// The apps a preview comes up with. Only the chosen ones are marked: the ones
// they need, which come along, are said under them.
export function AppsPick({ apps, chosen, onChange }: { apps: Choice[]; chosen: string[]; onChange: (chosen: string[]) => void }) {
  const up = withNeeds(apps, chosen);
  const along = up.filter((name) => !chosen.includes(name));
  const options = apps.map(({ name, why }) => ({
    value: name,
    on: chosen.includes(name),
    detail: along.includes(name) ? (
      <span title={`Dependencia de ${list(neededBy(apps, up, name))}`}>
        <Glyph name="link" label="Dependencia de" /> {list(neededBy(apps, up, name))}
      </span>
    ) : (
      why
    ),
  }));

  return (
    <div className="field">
      <span>Aplicaciones</span>
      <MultiSelect
        id="dlg-apps"
        label="Aplicaciones"
        options={options}
        onToggle={(name, on) => onChange(on ? [...chosen, name] : chosen.filter((other) => other !== name))}
      />
      {along.length ? <small>También levanta {list(along)}</small> : null}
      {up.length ? null : <small className="bad">Falta elegir al menos una.</small>}
    </div>
  );
}
