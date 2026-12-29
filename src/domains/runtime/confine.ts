// What an app on a checkout of the agent's (#257, AppUpOptions.as) may ask
// of ronin's Docker. Its compose runs as root, and what it says can come
// from the agent — a .env it left in the checkout — or from a PR's head. So
// the stack reaches only its checkout. Its commands run in its box.

// What would let a container out of the stack: onto the host's files
// beyond the checkout, its devices, its namespaces, or another stack's
// volumes.
const ESCAPES = [
  'privileged',
  'cap_add',
  'devices',
  'device_cgroup_rules',
  'security_opt',
  'pid',
  'ipc',
  'network_mode',
  'userns_mode',
  'uts',
  'cgroup_parent',
  'volumes_from',
];

// Of `docker compose config --format json --no-env-resolution`: every path
// it reads or mounts inside `dir` — bind mounts, env files, build contexts,
// secrets and configs from files — volumes only its own and plain, nothing
// of ESCAPES. Throws with everything that isn't.
export function confineCompose(resolved: any, dir: string): void {
  const problems: string[] = [];
  const inside = (source: unknown) => typeof source === 'string' && (source === dir || source.startsWith(`${dir}/`));
  const outside = (what: string, source: unknown) =>
    problems.push(`${what} ${typeof source === 'string' ? source : JSON.stringify(source)}, fuera del checkout`);
  for (const [name, service] of Object.entries<any>(resolved.services ?? {})) {
    for (const key of ESCAPES) if (service[key] !== undefined && service[key] !== false) problems.push(`${name}: ${key}`);
    for (const volume of Array.isArray(service.volumes) ? service.volumes : []) {
      if (volume?.type === 'bind' && !inside(volume.source)) outside(`${name}: monta`, volume.source);
    }
    for (const file of Array.isArray(service.env_file) ? service.env_file : []) {
      const path = typeof file === 'string' ? file : file?.path;
      if (!inside(path)) outside(`${name}: lee`, path);
    }
    const build = service.build;
    if (build) {
      if (typeof build !== 'object' || !inside(build.context)) outside(`${name}: construye desde`, typeof build === 'object' ? build.context : build);
      for (const context of Object.values<unknown>(build.additional_contexts ?? {})) {
        if (!inside(context)) outside(`${name}: construye con`, context);
      }
    }
  }
  for (const [name, volume] of Object.entries<any>(resolved.volumes ?? {})) {
    if (volume?.external) problems.push(`volumen ${name}: external`);
    if (volume?.driver_opts) problems.push(`volumen ${name}: driver_opts`);
    if (volume?.driver && volume.driver !== 'local') problems.push(`volumen ${name}: driver ${volume.driver}`);
  }
  for (const kind of ['secrets', 'configs'] as const) {
    for (const [name, item] of Object.entries<any>(resolved[kind] ?? {})) {
      if (item?.external) problems.push(`${kind} ${name}: external`);
      if (item?.environment !== undefined) problems.push(`${kind} ${name}: environment`);
      if (item?.file !== undefined && !inside(item.file)) outside(`${kind} ${name}: lee`, item.file);
    }
  }
  if (problems.length > 0) throw new Error(`el compose de la aplicación pide más de lo que se le da en un checkout del agente: ${problems.join('; ')}`);
}
