import { describe, expect, it } from 'vitest';
import { snapshotCompose } from '../app/snapshot-stack.js';

describe('snapshotCompose (#1566)', () => {
  const resolved = {
    services: {
      db: {
        build: { context: '/w/db' },
        image: 'db:dev',
        ports: [{ target: 5432, published: '41000' }],
        networks: { default: null },
        depends_on: { init: { condition: 'service_completed_successfully' } },
        environment: { POSTGRES_PASSWORD: 'seed' },
        volumes: [
          { type: 'volume', source: 'data', target: '/var/lib/postgresql/data' },
          { type: 'volume', target: '/backups' },
          { type: 'bind', source: '/w/init', target: '/docker-entrypoint-initdb.d' },
        ],
      },
      api: { build: { context: '/w/api' }, volumes: [{ type: 'volume', source: 'uploads', target: '/uploads' }] },
    },
    volumes: { data: { name: 'workshop_data' }, uploads: { name: 'workshop_uploads', external: true } },
    networks: { default: { name: 'workshop_default' } },
  };

  it('never opens the volumes of the preview: they lose the name they have there', () => {
    const config = snapshotCompose(resolved, { db: 'sha256:pg' }, 'now');

    expect(config.volumes).toEqual({ data: {} });
    expect(JSON.stringify(config)).not.toContain('workshop_');
  });

  it('brings up only the services of the copy, with their image and nothing of the preview around', () => {
    const config = snapshotCompose(resolved, { db: 'sha256:pg' }, 'now');

    expect(config.services).toEqual({
      db: {
        image: 'sha256:pg',
        pull_policy: 'never',
        environment: { POSTGRES_PASSWORD: 'seed' },
        labels: { 'ronin.snapshot.stack': 'now' },
        volumes: [resolved.services.db.volumes[0], resolved.services.db.volumes[1], { ...resolved.services.db.volumes[2], read_only: true }],
      },
    });
  });
});
