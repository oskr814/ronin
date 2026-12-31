---
title: "Publicar una versión"
description: "Un tag con la fecha construye la imagen de ronin para Intel y ARM, la prueba y la publica en GHCR."
---

Una versión de ronin es una imagen de Docker en `ghcr.io/oskr814/ronin`, con el nombre de su tag: la fecha y el número de versión de ese día, como `v2026.12.24-1`. La publica el workflow [`publish.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/publish.yml) al subir el tag.

Una instalación nueva descarga la última, y pasa a otra solo cuando se le pide: ver [Docker](/ronin/operar/docker/) y [Modo personal](/ronin/operar/modo-personal/#actualizar).

Sale **una por semana, los jueves**, y es la última candidata que se probó. Una fuera de ese día es solo para algo urgente: una vulnerabilidad, una pérdida de datos o algo que impide usar ronin. Lo demás espera al jueves.

## De la candidata a la versión

Una candidata (*release candidate*) es un tag sobre un commit de `main`: lo que se mergea después no entra en ella. Cada tag lleva la fecha del día en que se crea.

| Día | Tag | Commit |
| --- | --- | --- |
| Lunes, la candidata | `v2026.12.21-rc.1` | el último de `main` |
| Martes, con un arreglo | `v2026.12.22-rc.1` | el último de `main`, con el arreglo y lo que se mergeó desde el lunes |
| Jueves, la versión | `v2026.12.24-1` | el mismo de `v2026.12.22-rc.1` |

### 1. Crear la candidata

La decide quien mantiene el repositorio, desde `main` y con el CI en verde:

```bash
git fetch origin --tags
tag="$(git tag | scripts/next-version.sh "$(date -u +%Y.%m.%d)" rc)"
git tag "$tag" origin/main && git push origin "$tag"
```

Se publica como *pre-release*: el tablero no la avisa y `--version latest` no la toma. En un día que ya tiene una versión no se crea una candidata, porque quedaría como anterior a ella: va con la fecha del día siguiente.

### 2. Probarla

En una instalación de prueba, por su nombre y después de [respaldar](/ronin/operar/respaldos/). Si trae una migración, volver a la versión anterior pide [restaurar el respaldo](/ronin/operar/docker/#volver-a-una-versión):

```bash
scripts/deploy.sh --version v2026.12.21-rc.1
```

Si algo falla, se arregla en `main` y se crea otra. Para probar un cambio suelto no hace falta una candidata: se [construye la imagen](#probar-sin-publicar) desde su rama.

### 3. Publicar la versión

Los jueves, el workflow [`weekly-version.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/weekly-version.yml) crea el tag de la versión en el commit de la última candidata, si su CI está en verde. Sin una candidata más nueva que la última versión, esa semana no sale ninguna. Se puede correr otro día desde **Actions → Weekly version**.

La release queda en borrador y dice de qué candidata salió. **Se publica solo si esa candidata se probó** (ver [Publicar la release](#publicar-la-release)); si no, se borra el borrador y ninguna instalación cambia. Su tag se queda, y la próxima versión sale de una candidata nueva.

#### Crear el tag a mano

Hace falta si GitHub rechaza el del workflow, porque `main` cambió otro workflow después de la candidata. Va en el commit de la candidata que se probó, no en `main`, y con su CI en verde:

```bash
git fetch origin --tags
tag="$(git tag | scripts/next-version.sh "$(date -u +%Y.%m.%d)")"
git tag "$tag" 'v2026.12.22-rc.1^{commit}' && git push origin "$tag"
```

Lo demás sigue igual: `publish.yml` construye la imagen y deja la release en borrador.

### Qué pasa con las candidatas

Al publicar la versión, el workflow [`candidates.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/candidates.yml) ordena las anteriores a ella:

- **La pre-release** se borra: en la lista quedan solo las versiones.
- **El tag** se queda: dice qué se probó.
- **La imagen** se borra a los 60 días, cuando se publica una versión. Hasta entonces la puede necesitar una instalación que la corre o un respaldo.

Una instalación que corre una candidata recibe el aviso de la versión y pasa a ella como a cualquier otra.

### Algo urgente

Si `main` no tiene nada sin probar, se crea una candidata, se prueba y se corre **Weekly version** en el momento. Si lo tiene, el arreglo sale en una rama temporal `release/…` desde la última versión:

1. El arreglo se mergea en `main`, como siempre.
2. Se lleva a la rama: `git switch -c release/v2026.12.24 v2026.12.24-1`, `git cherry-pick <commit>` y `git push -u origin HEAD`.
3. Con el CI de la rama en verde, la candidata se crea en su último commit en vez de en `origin/main`, se prueba y se corre **Weekly version**.
4. Publicada la versión, se borra la rama. Una candidata de antes no tiene el arreglo y ya no se publica: hace falta otra desde `main`.

## Qué hace el workflow

Con el tag de una candidata o de una versión, `publish.yml`:

1. comprueba que tenga ese formato, que esté en `main` o en una rama `release/…`, y que no se haya publicado antes;
2. construye la imagen en una máquina Intel y en una ARM, y corre en cada una `scripts/check-image.sh`: sus herramientas, la descarga de Claude Code y Codex, el navegador y las licencias;
3. si las dos pasan, las publica con un solo tag y firma de dónde salieron;
4. crea la release, con el instalador (`install.sh`) adjunto y firmado: la de una versión, en borrador; la de una candidata, publicada como *pre-release*.

La imagen de la versión se construye otra vez desde el commit de la candidata, y pasa las mismas pruebas.

Las instalaciones ven la versión cuando se publica su release: es la que miran para saber cuál es la última.

Una versión no cambia después de publicada: para corregir algo, se publica otra. No hay `latest`, así que ninguna instalación cambia de versión sin pedirlo.

### Lo que no cambió no se descarga otra vez

Una imagen son capas, y una instalación solo descarga las que no tiene. Por eso cada versión toma de la anterior las que no cambiaron, de una caché en GHCR por arquitectura (`:cache-amd64` y `:cache-arm64`, que no son versiones). Si solo cambió el código, son unos 4 MB de 390.

Lo que viene de Debian (Chromium, `git`) se renueva en la primera versión de cada semana, para traer sus arreglos de seguridad: esa pesa unos 230 MB. Para renovarlo antes, se borran esas dos etiquetas en GHCR y se publica otra versión.

## Las versiones de Claude Code y Codex

Cada versión de ronin fija la de los agentes en `agents.json`. Los lunes, el workflow [`agents.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/agents.yml) abre un pull request si hay una más nueva: de Claude Code, la que npm marca como `stable`; de Codex, la última con al menos 3 días publicada. El CI la prueba con los programas reales, y **al aprobarlo se mergea solo**.

- Si salen otras antes de aprobarlo, se abre un pull request nuevo y se cierra el anterior: una aprobación vale solo para las versiones que se vieron.
- Cerrarlo sin mergear descarta esas versiones: no se vuelven a proponer.
- A mano, `pnpm pin-agent <claude|codex> <versión>` fija cualquier otra.

### La GitHub App

El pull request y el tag los crea la GitHub App `ronin-releases`, porque con el token de Actions no arrancarían los otros workflows. Puede escribir contenido y pull requests en este repositorio, y no se salta ninguna regla de `main`. Su clave es el secreto `RELEASES_APP_KEY` del environment `releases`, que solo se usa desde `main`. Para cambiarla, se genera otra en la página de la App, se guarda y se borra la anterior:

```bash
gh secret set RELEASES_APP_KEY --env releases --repo Oskr814/ronin < clave.pem
```

## Las demás versiones

Las imágenes base van fijadas por digest y las acciones de GitHub por commit. Los lunes, Dependabot (`.github/dependabot.yml`) propone lo nuevo de eso y de las dependencias, una semana después de que sale. **Sus pull requests no se mergean solos.**

- **Las imágenes** llegan juntas en un pull request. La prueba completa de la imagen corre solo si cambia el `Dockerfile`; el Docker interno y Tailscale de `compose.yml` se prueban a mano.
- **Una versión mayor** de una imagen o de una dependencia no se propone, y se sube a mano: la de Postgres necesita migrar los datos, y la de Node se cambia también en los workflows. Las de las acciones sí llegan.
- **La versión de pnpm** es la misma en `packageManager` de los dos `package.json`, en el `Dockerfile` y en los workflows. Se cambia en todos a la vez.
- **La primera línea del `Dockerfile`** (`# syntax=`) se actualiza a mano, porque Dependabot no la lee.
- **`gh`** también se sube a mano: su versión y el sha256 del `.deb` de cada arquitectura van en el `Dockerfile` (`GH_VERSION`, `GH_SHA256_AMD64` y `GH_SHA256_ARM64`). Se cambian los tres a la vez, con lo que dice el `checksums.txt` de [su release](https://github.com/cli/cli/releases). Con otro paquete, la imagen no se construye.

El workflow [`audit.yml`](https://github.com/Oskr814/ronin/blob/main/.github/workflows/audit.yml) revisa las dependencias de producción cuando cambian y cada lunes. Falla si una tiene una vulnerabilidad conocida alta o crítica. Se arregla subiendo esa dependencia o, si la trae otra, con `pnpm.overrides` en `package.json`.

## Publicar la release

El borrador está en [Releases](https://github.com/Oskr814/ronin/releases), con su texto listo: la lista de pull requests desde la versión anterior, que genera GitHub. No hace falta agregarle nada a mano. Se revisa que esté el instalador, y *Publish release*.

Cada línea es el título de un pull request, y por eso los títulos siguen [una regla](https://github.com/Oskr814/ronin/blob/main/CONTRIBUTING.md#el-título). Uno con `!` (`feat!: …`) pide hacer algo al actualizar, y sus pasos están en ese pull request.

El instalador tiene que estar adjunto antes de publicarla. Si falta, el comando de instalación deja de funcionar, porque lo toma de la última release.

### Las versiones anteriores se quedan

No se borran, aunque tengan errores ya corregidos: hacen falta para volver atrás, y quien corre una necesita saber qué se arregló después.

- **Con una vulnerabilidad:** se publica un aviso en [Security → Advisories](https://github.com/Oskr814/ronin/security/advisories), con las versiones afectadas y la que la corrige.
- **Con un error grave,** como una pérdida de datos: su texto empieza con «No usar: corregido en v…».
- **Se borra solo** la que publicó un secreto o datos privados, y también su imagen en GHCR. El secreto, además, se cambia.

### Que no se pueda cambiar después

En **Settings → General**, en la sección *Releases*, *Enable release immutability* bloquea los archivos y el tag de cada release al publicarla. Vale para las que se publiquen desde entonces. El título y el texto se pueden seguir corrigiendo.

## Comprobar de dónde salió

La atestación dice qué commit y qué workflow construyeron la imagen. Hace falta una versión reciente de `gh`, que tenga `gh attestation`:

```bash
gh attestation verify oci://ghcr.io/oskr814/ronin:v2026.12.24-1 --repo Oskr814/ronin
```

Los scripts la comprueban solos al descargar una versión, si la máquina tiene ese `gh` con la sesión iniciada. Para el instalador, ver [Comprobar el instalador](/ronin/operar/docker/#comprobar-el-instalador).

## Probar sin publicar

Un pull request que cambia `publish.yml` o `scripts/check-image.sh` construye y prueba las dos imágenes, sin publicarlas. También se puede correr a mano desde **Actions → Publish**. En tu máquina:

```bash
docker build -t ronin:prueba .
scripts/check-image.sh ronin:prueba
```
