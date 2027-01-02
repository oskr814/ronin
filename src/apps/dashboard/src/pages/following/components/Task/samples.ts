import { WEEK, type TaskInput } from '@apps/dashboard/src/lib/tasks.js';

// Where a new one can start from: each is changed as any other.
export const SAMPLES: Array<Pick<TaskInput, 'title' | 'ask' | 'days' | 'at' | 'proposes'>> = [
  {
    title: 'Errores nuevos',
    ask: 'Revisa en la herramienta de errores conectada los que aparecieron o crecieron desde la última vez. Cuenta los que afectan a personas, desde cuándo y qué cambio coincide, y propón un issue para cada uno que lo amerite. Deja fuera el ruido.',
    days: WEEK,
    at: '08:00',
    proposes: true,
  },
  {
    title: 'Trabajo sin movimiento',
    ask: 'Busca los cambios abiertos y los issues en curso que llevan más de 3 días sin movimiento. De cada uno, di a quién espera, desde cuándo y por qué.',
    days: [1],
    at: '09:00',
    proposes: false,
  },
  {
    title: 'Builds que fallan',
    ask: 'Revisa los checks que fallaron en la rama principal durante la última semana. Agrúpalos por causa, di cuáles son pruebas inestables y cuáles fallas reales, y propón un issue para lo que se repite.',
    days: [5],
    at: '16:00',
    proposes: true,
  },
];
