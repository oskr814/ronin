import { appsTouched } from '@domains/runtime/manifest.js';
import { config } from '@platform/config/config.js';
import type { ActionDraft, PreviewView } from '../types.js';

interface PreviewContext {
  prNumber: number;
  // « en #12», when the item isn't the pull request itself.
  on: string;
  preview: PreviewView | undefined;
  apps: string[];
  paths: Record<string, string>;
  // What the pull request changes, once read.
  files: string[] | undefined;
}

// What a pull request offers about its preview (#1073, #1586).
export function previewActions({ prNumber, on, preview, apps, paths, files }: PreviewContext): ActionDraft[] {
  const actions: ActionDraft[] = [];
  // With several apps, which one: the one up now, or the only one the PR changes.
  const touched = apps.length > 1 && files ? appsTouched(Object.fromEntries(apps.map((a) => [a, { path: paths[a] ?? '' }])), files) : [];
  const up = preview && apps.includes(preview.appName) ? preview.appName : undefined;
  const pick = up
    ? { app: up, appNote: preview?.paused ? 'pausada' : 'arriba ahora' }
    : touched.length === 1
      ? { app: touched[0], appNote: 'la que cambia el pull request' }
      : {};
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
      ...(apps.length > 1 ? { apps, ...pick } : {}),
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
      help: preview.paused ? `${preview.appName}, pausada: se borran también sus datos.` : `${preview.appName}, arriba ahora.`,
    });

  return actions;
}
