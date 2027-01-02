import { describe, expect, it } from 'vitest';
import type { MainState } from '@platform/integrations/github/main-branch.js';
import { briefMail } from '../mail.js';
import { ofGrafana, ofMain, ofSentry, ofTsuga } from '../urgent/readings.js';

// What's urgent without an agent looking (#961), and what of it goes by email. Invented data.

const SHOP = 'northwind/shoppingcart';
const NOW = Date.parse('2026-12-16T18:00:00Z');
const hours = (...last: number[]) => [...Array.from({ length: 24 - last.length }, () => 9), ...last].map((n, i) => [1_765_000_000 + i * 3_600, n]);

describe('a main branch that breaks', () => {
  const commit = (at: string, sha = 'b8e3781aa') => ({ sha, title: 'feat: cupones', at });
  const failing = (over: Partial<MainState> = {}): MainState => ({
    branch: 'main',
    state: 'failing',
    since: commit('2026-12-16T17:30:00Z'),
    last: commit('2026-12-16T17:30:00Z'),
    ...over,
  });

  it('is urgent since the commit that broke it, and over once it passes', () => {
    // Act
    const broke = ofMain(SHOP, failing(), NOW);
    const passes = ofMain(SHOP, { branch: 'main', state: 'passing', since: null, last: null }, NOW);

    // Assert
    expect(broke).toMatchObject({ seen: [{ repo: SHOP, key: 'main', facts: expect.stringContaining('b8e3781') }], over: false });
    expect(passes).toEqual({ seen: [], over: true });
  });

  it('is not when nobody saw it pass, when it has been broken for days, or when its checks have not ended', () => {
    // Act
    const looks = [failing({ since: null }), failing({ since: commit('2026-12-12T17:30:00Z') }), failing({ state: 'unknown' })].map((m) =>
      ofMain(SHOP, m, NOW),
    );

    // Assert
    expect(looks).toEqual([
      { seen: [], over: false },
      { seen: [], over: false },
      { seen: [], over: false },
    ]);
  });
});

describe('an error that grows', () => {
  const error = (id: string, last: number[], userCount: number) => ({ id, title: 'El pago falla', userCount, stats: { '24h': hours(...last) } });

  it('is urgent when it is many more than before, and reaches many people', () => {
    // Arrange
    const items = [error('1', [300, 40], 87), error('2', [12, 3], 87), error('3', [60, 10], 2), error('4', [180, 90], 0)];

    // Act
    const seen = ofSentry(SHOP, 'sentry', { items });

    // Assert
    expect(seen.map((s) => s.key)).toEqual(['sentry:1', 'sentry:4']);
    expect(seen[0]!.facts).toContain('340 veces en las últimas dos horas; antes, unas 9 por hora. Afectó a 87 personas.');
  });

  it('is not one that always happens that much', () => {
    // Arrange
    const noisy = { id: '5', title: 'Ruido', userCount: 900, stats: { '24h': Array.from({ length: 24 }, (_, i) => [i, 400]) } };

    // Act
    const seen = [...ofSentry(SHOP, 'sentry', { items: [noisy] }), ...ofTsuga(SHOP, 'tsuga', [{ id: 'a', times: 400 }], [{ id: 'a', times: 9_600 }])];

    // Assert
    expect(seen).toEqual([]);
  });

  it('is told of Tsuga against the rest of the day, also one that is new', () => {
    // Act
    const seen = ofTsuga(
      SHOP,
      'tsuga',
      [
        { id: 'a', title: 'Falla', times: 500 },
        { id: 'b', title: 'Nuevo', times: 250 },
      ],
      [{ id: 'a', times: 960 }],
    );

    // Assert
    expect(seen.map((s) => s.key)).toEqual(['tsuga:a', 'tsuga:b']);
  });

  it('reads nothing of an answer that is not what it expects', () => {
    expect([ofSentry(SHOP, 's', null), ofSentry(SHOP, 's', { items: [{}] }), ofTsuga(SHOP, 't', 'x', null), ofGrafana(SHOP, 'g', {}, NOW)]).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });
});

describe('an alert', () => {
  it('is urgent only when it fires, since today, and its team says it is critical', () => {
    // Arrange
    const alert = (uid: string, severity: string, state = 'firing', since = '2026-12-16T17:50:00Z') => ({
      uid,
      name: 'Pagos caídos',
      state,
      labels: { severity },
      active: [{ since }],
    });

    // Act
    const seen = ofGrafana(
      SHOP,
      'grafana',
      [alert('1', 'Critical'), alert('2', 'warning'), alert('3', 'critical', 'pending'), alert('4', 'critical', 'firing', '2026-12-10T10:00:00Z')],
      NOW,
    );

    // Assert
    expect(seen.map((s) => s.key)).toEqual(['grafana:1']);
  });
});

describe('by email', () => {
  const BASE = 'https://tablero.example.com';

  it('goes as plain text, with whole links', () => {
    // Act
    const mail = briefMail(
      { urgent: false, text: '**Dos puntos para hoy**\n\n1. **El pago falla.** Mira [#41](/northwind/shoppingcart/issues/41).' },
      'persona@gmail.com',
      BASE,
    );

    // Assert
    expect(mail).toMatchObject({ to: 'persona@gmail.com', subject: 'Resumen: Dos puntos para hoy' });
    expect(mail!.text).toContain(`1. El pago falla. Mira #41 (${BASE}/northwind/shoppingcart/issues/41).`);
  });

  it('does not go without news, or when it was not urgent', () => {
    // Act
    const mails = ['Nada nuevo desde ayer.', '**No es urgente:** ya pasó.'].map((text, i) => briefMail({ urgent: i === 1, text }, 'persona@gmail.com', BASE));

    // Assert
    expect(mails).toEqual([null, null]);
  });
});
