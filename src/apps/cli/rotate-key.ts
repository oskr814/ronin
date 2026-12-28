// Seals again, with RONIN_CONNECTIONS_KEY_NEXT, everything sealed with
// RONIN_CONNECTIONS_KEY. Called by scripts/rotate-key.sh, which stops ronin
// before and changes the key in its .env after. On an installation without
// Docker, by hand, with ronin stopped:
//   node dist/apps/cli/rotate-key.js [--check]
//     --check   says what it would do, and changes nothing
// Never prints a key nor what it opens.
import { closeDb, getDb } from '@platform/db/db.js';
import { recordChange } from '@platform/config/settings-store.js';
import { reseal, ResealError } from '@platform/integrations/registry/reseal.js';

const check = process.argv.includes('--check');

try {
  const from = process.env.RONIN_CONNECTIONS_KEY ?? '';
  const to = process.env.RONIN_CONNECTIONS_KEY_NEXT ?? '';
  const { moved, already, lost } = await reseal(getDb(), from, to, { check });
  console.log(`${check ? 'Credenciales para volver a cifrar' : 'Credenciales cifradas con la clave nueva'}: ${moved}.`);
  if (already) console.log(`Ya estaban con la clave nueva: ${already}.`);
  if (lost.length) console.log(`No se abren con la clave actual y quedan como estaban:\n${lost.map((what) => `  - ${what}`).join('\n')}`);
  if (!check && moved) await recordChange({ login: 'terminal', what: 'Instalación · clave de las conexiones', from: '—', to: 'cambiada' });
} catch (error) {
  console.error(`rotar la clave: ${error instanceof ResealError ? error.message : `no se pudo: ${(error as Error).message}`}`);
  process.exitCode = 1;
} finally {
  await closeDb();
}
