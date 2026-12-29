import { describe, it, expect, vi } from 'vitest';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin-agent' } }));

import {
  chooseManifest,
  describeTtl,
  parsePreviewData,
  previewPorts,
  previewPrFromDirName,
  renderDataAdjusted,
  renderPreviewData,
  renderPreviewFailed,
  renderPreviewReady,
  resolvePreviewArgs,
} from '../preview.js';
import { appsTouched } from '@domains/runtime/manifest.js';
import type { AppDefinition } from '@domains/runtime/types.js';

describe('previewPorts', () => {
  const app = { box: { ports: [4000, 3000] } } as unknown as AppDefinition;
  const ctx = { port: { 4000: 41234, 3000: 41235 } };

  it('publishes the page first, then the other apps', () => {
    expect(previewPorts({ app, ctx, baseUrl: 'http://127.0.0.1:41235' })).toEqual([41235, 41234]);
  });
});

describe('previewPrFromDirName', () => {
  it('reads only preview worktree directories', () => {
    expect(previewPrFromDirName('preview-pr-818')).toBe(818);
    expect(previewPrFromDirName('ronin-818-slice-1')).toBeNull();
    expect(previewPrFromDirName('app-backoffice')).toBeNull();
    expect(previewPrFromDirName('preview-pr-818-old')).toBeNull();
  });
});

describe('renderPreviewReady', () => {
  it('gives the URL, the commit, and how to take it down', () => {
    const body = renderPreviewReady(
      {
        appName: 'backoffice',
        sha: 'abcdef1234567',
        url: 'https://runner.tail.ts.net:5173',
      },
      'ronin-agent',
    );
    expect(body).toContain('**https://runner.tail.ts.net:5173**');
    expect(body).toContain('`abcdef1`');
    expect(body).toContain('Desde el tablero se baja antes.');
  });

  it('gives the URL of the other pages too', () => {
    const pages = [
      { name: 'tienda', url: 'https://h:20001' },
      { name: 'panel', url: 'https://h:20002' },
    ];

    const body = renderPreviewReady({ appName: 'tienda', sha: 'abcdef1234567', url: 'https://h:20001', pages }, 'r');

    expect(body).toContain('También: `panel` en https://h:20002.');
  });

  it('says when it goes on its own', () => {
    const result = { appName: 'backoffice', sha: 'abcdef1234567', url: 'https://h:20001' };
    expect(renderPreviewReady(result, 'r', 60)).toContain('se pausa sola en 1 hora, con sus datos)');
    expect(renderPreviewReady(result, 'r', 0)).toContain('se baja sola al mergear o cerrar el pull request)');
  });

  // #678: the address, how long it lives and how to take it down, in one line; no instructions repeated every time.
  it('says what matters in its first line, and nothing that /help already says', () => {
    const result = { appName: 'webapp', sha: 'abcdef1234567', url: 'https://h:20001' };

    const body = renderPreviewReady(result, 'ronin', 60);

    expect(body.split('\n')[0]).toBe(
      '🚀 Preview de `webapp` lista: **https://h:20001** (commit `abcdef1`, solo desde la tailnet; se pausa sola en 1 hora, con sus datos). Desde el tablero se baja antes.',
    );
    expect(body).not.toContain('se suma a lo que piden');
    expect(body.length).toBeLessThan(260);
  });
});

describe('describeTtl', () => {
  it('reads in hours when it can', () => {
    expect(describeTtl(60)).toBe('1 hora');
    expect(describeTtl(120)).toBe('2 horas');
    expect(describeTtl(90)).toBe('90 minutos');
    expect(describeTtl(1)).toBe('1 minuto');
  });
});

describe('renderPreviewReady with prepared data', () => {
  const base = { appName: 'backoffice', sha: 'abcdef1234567', url: 'https://h:1' };

  it('says no data was prepared when «Cómo probar» asks only for the seed, and how to ask for more', () => {
    // Arrange
    const result = { ...base, data: { preparado: [], noPreparado: [], seedOnly: true } };

    // Act
    const body = renderPreviewReady(result, 'r');

    // Assert
    expect(body).toContain('Se prueba con los datos y los usuarios del seed base');
    expect(body).toContain('se pide en el chat');
    expect(body).not.toContain('Ahora preparo los datos');
  });

  it('lists what was prepared and what was not', () => {
    const body = renderPreviewReady(
      {
        ...base,
        data: {
          preparado: ['Cliente Default Dev (/clientes/15) con 30 catálogos, 4 vencidos'],
          noPreparado: ['Un catálogo sin productos: la API no lo permite'],
        },
      },
      'ronin-agent',
    );
    expect(body).toContain('**Datos para probarlo**\n- Cliente Default Dev (/clientes/15) con 30 catálogos, 4 vencidos');
    expect(body).toContain('**Lo que no pude preparar**\n- Un catálogo sin productos: la API no lo permite');
  });

  it('says when nothing was needed, and when the preparation failed', () => {
    expect(renderPreviewReady({ ...base, data: { preparado: [], noPreparado: [] } }, 'r')).toContain('No hizo falta preparar datos');
    expect(renderPreviewReady({ ...base, data: { error: 'timed out' } }, 'r')).toContain('No pude preparar los datos para probar el pull request (timed out)');
  });

  it('lists the seeded records to use when the base seed was enough', () => {
    const body = renderPreviewReady({ ...base, data: { preparado: [], noPreparado: [], base: ['Cliente Ejemplo: 14 catálogos, 3 vencidos'] } }, 'r');
    expect(body).toContain('No hizo falta preparar datos: se prueba con los seeds base.\n\n- Cliente Ejemplo: 14 catálogos, 3 vencidos');
  });

  it('says nothing about data when it was not attempted', () => {
    expect(renderPreviewReady(base, 'r')).not.toMatch(/datos/i);
  });

  // #898, part 5: the URL goes out as soon as the app is up.
  it('says the data comes after when it is still to prepare', () => {
    // Arrange
    const pendingData = async () => undefined;

    // Act
    const fresh = renderPreviewReady({ ...base, pendingData }, 'r');
    const resumed = renderPreviewReady({ ...base, pendingData, data: { preparado: ['Un cliente'], noPreparado: [] } }, 'r');

    // Assert
    expect(fresh).toContain('Ahora preparo los datos para probarlo; mientras tanto se abre con los seeds base.');
    expect(resumed).not.toContain('Ahora preparo los datos');
  });
});

describe('renderPreviewData', () => {
  it('tells the data once prepared', () => {
    // Arrange
    const data = { preparado: ['3 catálogos vencidos'], noPreparado: [] };

    // Act
    const first = renderPreviewData(data);
    const failed = renderPreviewData({ error: 'timed out' });

    // Assert
    expect(first).toBe('📋 Los datos para probar este pull request están listos.\n\n**Datos para probarlo**\n- 3 catálogos vencidos');
    expect(failed).toMatch(/^⚠️ No pude preparar los datos/);
  });
});

describe('renderDataAdjusted (#1073)', () => {
  it('says what changed and what could not be done, not all the data again', () => {
    const body = renderDataAdjusted({ ajustado: ['Borré a Ana Ejemplo'], preparado: ['Pedido 12, vencido'], noPreparado: ['Un cliente sin email'] });

    expect(body).toContain('- Borré a Ana Ejemplo');
    expect(body).toContain('- Un cliente sin email');
    expect(body).not.toContain('Pedido 12');
  });

  it('says the data stays as it was when it failed, or when nothing changed', () => {
    expect(renderDataAdjusted({ error: 'se acabó el tiempo' })).toBe('⚠️ No pude ajustar los datos de la preview (se acabó el tiempo): quedan los que había.');
    expect(renderDataAdjusted({ ajustado: [], preparado: [], noPreparado: [] })).toBe('No hizo falta cambiar los datos de la preview.');
  });
});

describe('parsePreviewData', () => {
  it('keeps only non-empty strings and tolerates missing fields', () => {
    expect(parsePreviewData('{"preparado": ["a", "", 3, " b "]}')).toEqual({ preparado: ['a', 'b'], noPreparado: [] });
  });

  // #898, part 5: it's the agent's last message, maybe with words or a fence around it.
  it('takes the JSON out of an answer', () => {
    // Arrange
    const answer = 'Listo.\n```json\n{"preparado": ["Un cliente con 3 pedidos"], "noPreparado": []}\n```';

    // Act
    const data = parsePreviewData(answer);

    // Assert
    expect(data).toEqual({ preparado: ['Un cliente con 3 pedidos'], noPreparado: [] });
    expect(() => parsePreviewData('no pude')).toThrow(/no tiene el JSON/);
  });

  it('keeps the seeded records to try the PR with, when the base seed was enough', () => {
    const data = parsePreviewData('{"preparado": [], "noPreparado": [], "usar": ["Cliente Ejemplo: 14 catálogos", ""]}');

    expect(data).toEqual({ preparado: [], noPreparado: [], base: ['Cliente Ejemplo: 14 catálogos'] });
  });
});

describe('resolvePreviewArgs', () => {
  const apps = ['backoffice', 'web', 'web admin'];

  it('names none without one, with everything as the instruction', () => {
    expect(resolvePreviewArgs(undefined, apps)).toEqual({ names: [] });
    expect(resolvePreviewArgs('un cliente\ncon 40 catálogos', apps)).toEqual({ names: [], instruction: 'un cliente\ncon 40 catálogos' });
  });

  it('takes the app named first, the longest name that fits', () => {
    expect(resolvePreviewArgs('Backoffice', apps)).toEqual({ names: ['backoffice'] });
    expect(resolvePreviewArgs('web admin un cliente', apps)).toEqual({ names: ['web admin'], instruction: 'un cliente' });
  });

  it('takes several with commas between them, and what follows is the instruction', () => {
    expect(resolvePreviewArgs('web admin, web , backoffice con pedidos', apps)).toEqual({
      names: ['web admin', 'web', 'backoffice'],
      instruction: 'con pedidos',
    });
    expect(resolvePreviewArgs('web\n\nbackoffice con 3 usuarios', apps)).toEqual({ names: ['web'], instruction: 'backoffice con 3 usuarios' });
    expect(resolvePreviewArgs('web, un cliente', apps)).toEqual({ names: ['web'], instruction: 'un cliente' });
  });

  it('a word that only starts like an app is not one', () => {
    expect(resolvePreviewArgs('webapp', apps)).toEqual({ names: [], instruction: 'webapp' });
  });
});

describe('appsTouched', () => {
  const apps = { backoffice: { path: 'apps/backoffice' }, web: { path: './apps/web/' }, root: { path: '.' } };

  it('names the apps with a changed file in their folder, never one at the root', () => {
    expect(appsTouched(apps, ['apps/backoffice/src/a.tsx', 'packages/ui/b.tsx'])).toEqual(['backoffice']);
    expect(appsTouched(apps, ['apps/web/x.ts', 'apps/backoffice/y.ts'])).toEqual(['backoffice', 'web']);
    expect(appsTouched(apps, ['apps/backoffice-old/z.ts', 'README.md'])).toEqual([]);
  });
});

describe('renderPreviewFailed', () => {
  it('puts the first line inline and the log tail in a collapsed block', () => {
    const body = renderPreviewFailed(new Error('"pnpm install" salió con código 1\nERR_PNPM_X\nmore'));
    expect(body).toContain('No pude levantar la aplicación: "pnpm install" salió con código 1');
    expect(body).toContain('<details>');
    expect(body).toContain('ERR_PNPM_X\nmore');
  });

  it('skips the block when there is no detail', () => {
    expect(renderPreviewFailed(new Error('no hay tailscale'))).not.toContain('<details>');
  });
});

describe('chooseManifest', () => {
  const old = JSON.stringify({ apps: { web: {} } });
  const written = (run: string) => JSON.stringify({ apps: [{ run, url: 'http://localhost:3000' }] });
  const [base, pr, stored] = ['base', 'pr', 'ronin'].map(written) as [string, string, string];

  it("takes the base's manifest unless the PR changes it, before the one in Ajustes", () => {
    expect(chooseManifest(false, base, pr, stored)).toEqual({ raw: base, from: 'base' });
    expect(chooseManifest(true, base, pr, stored)).toEqual({ raw: pr, from: 'pr' });
  });

  it('falls back to whichever exists', () => {
    expect(chooseManifest(false, null, pr)).toEqual({ raw: pr, from: 'pr' });
    expect(chooseManifest(true, base, null)).toEqual({ raw: base, from: 'base' });
    expect(chooseManifest(false, null, null, stored)).toEqual({ raw: stored, from: 'ronin' });
    expect(chooseManifest(false, null, null)).toBeNull();
  });

  it('never takes one of the format before, nor one that only has `agent` (#1586, #1044)', () => {
    const agent = JSON.stringify({ agent: { setup: { steps: [{ run: 'mise install' }] } } });

    expect(chooseManifest(true, old, old, stored)).toEqual({ raw: stored, from: 'ronin' });
    expect(chooseManifest(false, agent, agent, stored)).toEqual({ raw: stored, from: 'ronin' });
    expect(chooseManifest(true, old, old, old)).toBeNull();
  });
});
