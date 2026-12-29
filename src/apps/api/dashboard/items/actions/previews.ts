import { appsFor, type AppChoice, type UpApp } from '@domains/runtime/apps-up.js';
import { config } from '@platform/config/config.js';
import type { ActionDraft, PreviewView } from '../types.js';

interface PreviewContext {
  prNumber: number;
  // « en #12», when the item isn't the pull request itself.
  on: string;
  preview: PreviewView | undefined;
  apps: UpApp[];
  // What the pull request changes, once read.
  files: string[] | undefined;
}

const shown = ({ appName, pages }: PreviewView) => (pages ? new Intl.ListFormat('es').format(pages.map((page) => page.name)) : appName);

// The apps to pick from: the ones it has, when there's a preview; if not, the
// ones the pull request is about.
function choicesOf(apps: UpApp[], preview: PreviewView | undefined, files: string[] = []): AppChoice[] {
  if (!preview) return appsFor(apps, files);

  const why = preview.paused ? 'pausada' : 'arriba ahora';

  return apps.map(({ name, needs }) => ({
    name,
    ...(needs?.length ? { needs } : {}),
    ...(!preview.chosen || preview.chosen.includes(name) ? { on: true as const, why } : {}),
  }));
}

// What a pull request offers about its preview (#1073, #1586).
export function previewActions({ prNumber, on, preview, apps, files }: PreviewContext): ActionDraft[] {
  const actions: ActionDraft[] = [];
  const choices = choicesOf(apps, preview, files);
  // Off (Ajustes → General → Experimental), one left can only be taken down.
  if (config.previewsEnabled && preview && !preview.paused) {
    actions.push({
      id: 'preview-data',
      label: `Ajustar los datos de la preview${on}`,
      command: 'ajustar los datos',
      target: prNumber,
      help: 'Sobre los que ya tiene, sin volver a levantarla: agregar, corregir o quitar.',
      text: { required: true, label: 'Qué cambiar', placeholder: 'Por ejemplo: deja vencido el último pedido' },
    });
    actions.push({
      id: 'preview-reseed',
      label: `Recargar los datos base${on}`,
      command: 'recargar los datos base',
      target: prNumber,
      help: 'La base de esta preview se vacía y se carga de nuevo con el código del pull request. Lo creado a mano en la aplicación se pierde; los datos de prueba vuelven. La aplicación no responde mientras tanto.',
    });
  }
  if (config.previewsEnabled)
    actions.push({
      id: 'preview',
      label: `${preview?.paused ? 'Reanudar la preview' : preview ? 'Levantar de cero la preview' : 'Levantar una preview'}${on}`,
      command: '/preview',
      target: prNumber,
      ...(choices.length > 1 ? { choices } : {}),
      ...(preview && !preview.paused ? { rebuilds: { current: !preview.held } } : {}),
      help: preview?.paused
        ? 'Vuelve con sus datos, en el último commit. Con otro texto, se levanta de cero.'
        : preview
          ? 'Con una base y datos nuevos: lo que se preparó o se cambió en ella se pierde.'
          : 'Con los datos que piden los pasos de prueba del pull request.',
      text: {
        required: false,
        label: 'Qué preparar, además de los pasos de prueba (opcional)',
        placeholder: 'Por ejemplo: un cliente con más de 10 pedidos creados',
      },
    });
  if (preview)
    actions.push({
      id: 'preview-stop',
      label: `Bajar la preview${on}`,
      command: '/preview stop',
      target: prNumber,
      help: preview.paused ? `${shown(preview)}, pausada: se borran también sus datos.` : `${shown(preview)}, arriba ahora.`,
    });

  return actions;
}
