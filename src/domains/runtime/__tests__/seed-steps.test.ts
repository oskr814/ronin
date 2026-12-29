import { expect, it } from 'vitest';
import { databasesIn, hasBaseData, withDatabaseHealth } from '../seed-steps.js';

// The base data of an app (#1586): the commands that load it, and the databases that hold it.

it('an app has base data when a command of its file loads it', () => {
  expect(hasBaseData({ steps: [{ run: 'npm run build' }, { run: 'npm run seed', data: true }] })).toBe(true);
  expect(hasBaseData({ steps: [{ compose: 'up' }, { run: 'npm run seed' }] })).toBe(false);
});

it('databasesIn knows the databases of a stack by their image', () => {
  const services = { web: { image: 'node:24' }, db: { image: 'docker.io/library/postgres:17' }, cache: { image: 'redis:7' }, old: { image: 'mysql:8' } };

  expect(databasesIn(services)).toEqual(['db', 'old']);
});

it('withDatabaseHealth gives a check to a data service without one, and leaves the rest', () => {
  const own = { image: 'postgres:17', healthcheck: { disable: true } };

  const { services } = withDatabaseHealth({ services: { db: { image: 'postgres:17' }, own, web: { image: 'node:24' } } }, ['db', 'own']);

  expect(services!.db).toMatchObject({ healthcheck: { test: ['CMD-SHELL', expect.stringContaining('pg_isready -h 127.0.0.1')] } });
  expect(services!.own).toBe(own);
  expect(services!.web).toEqual({ image: 'node:24' });
});
