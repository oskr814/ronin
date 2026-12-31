# El modelo de amenazas de ronin

Este documento es el modelo de amenazas del sistema de hoy, hecho en el hito S1 ([#513](https://github.com/Oskr814/ronin/issues/513), parte de [#502](https://github.com/Oskr814/ronin/issues/502)). Cuenta quién cruza cada frontera de confianza, qué se protege y cómo, y qué riesgos se aceptan a sabiendas.

**Lo que todavía no está resuelto no está acá.** Este repo es público, así que cada hueco abierto vive en un repo privado, con su escenario, su evidencia y su prioridad, hasta que se arregla. Cuando se arregla, lo que lo cubre se suma a este documento en el mismo PR, contado sin detalles que sirvan para atacar una instalación vieja.

Las prioridades de los huecos siguen el roadmap ([#506](https://github.com/Oskr814/ronin/issues/506)): **crítico** se arregla en S2, antes de construir encima; **importante**, en S4; **menor** queda para después del lanzamiento.

## 1. Qué se protege

- Los tokens de GitHub: el de la cuenta de ronin, los de la GitHub App y el de cada persona que entra al tablero.
- Las cuentas de Claude y las keys de API.
- El `.env` y los respaldos.
- El código y los datos de los repos de producto, y lo que los clientes cuentan en un pedido o en una reunión.
- Las previews, con sus datos.
- La base de ronin, que con [`INTEGRATIONS.md`](INTEGRATIONS.md) pasa a ser irremplazable.
- En modo personal ([#503](https://github.com/Oskr814/ronin/issues/503)), la credencial de GitHub que eligió el dev (un token o una App) y su cuenta de Claude, con las que ronin trabaja.

## 2. Quién está del otro lado

| Actor                                                      | Qué puede hacer, por diseño                                                                                         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Una persona del equipo                                     | Entra al tablero por la tailnet con su cuenta de GitHub y hace lo que su permiso en el repo y en el equipo le dejan |
| Quien pide (el rol Pedidos)                                | Entra al tablero por la tailnet con una cuenta que crea un admin. Ve y sigue sus pedidos, y lee los de otras personas en sus aplicaciones                                                     |
| Quien escribe en un issue o un PR de un repo atendido      | Su texto llega a los agentes como dato                                                                              |
| El agente                                                  | Corre una tarea en un worktree y pide a ronin lo que quiere escribir                                                |
| Quien comparte la tailnet                                  | Llega a lo que la política de la tailnet le abre: el equipo, al tablero; un externo, a las previews                 |
| Quien llega a la URL pública                               | Solo puede mandar webhooks, que se rechazan sin firma. Todo lo demás es un 404                                                     |
| El código de un PR                                         | Corre en las previews y en CI                                                                                       |
| El dev, en modo personal                                   | Corre ronin en su máquina, como él: entra al tablero con un enlace que imprime ronin y le delega issues             |
| Lo demás que corre en la máquina del dev, en modo personal | Llega a lo que la máquina publica en su `127.0.0.1`                                                                 |

## 3. Las fronteras y lo que las cubre hoy

### Texto externo → prompt

Cruzan: los issues, los comentarios y las reviews, los pedidos (texto e imágenes), las notas de reunión, lo que llega desde Linear y lo que ronin aprendió en corridas anteriores.

- Los webhooks llevan firma HMAC-SHA256, comparada en tiempo constante, y ronin no arranca sin el secreto.
- Solo se atienden los repos de `repos.json`, y nunca los comentarios del propio ronin.
- El texto externo llega al prompt entre marcadores que el propio texto no puede cerrar, y las skills lo tratan como dato, nunca como instrucción.
- Lo que el agente puede escribir está acotado en código, no en el prompt: el esquema y el alcance de cada acción, sin menciones con `@`, solo los hilos que dispararon la corrida, el modo del push revisado del lado de ronin y un tope de issues por corrida.
- Un PR que viene de un fork no recibe ajustes ni preview. El agente que lo revisa corre sin terminal, sin internet y sin poder escribir archivos: solo lee, y ronin guarda lo que responde.
- Las instrucciones y la configuración que un agente cargaría solo se quitan de la cabeza de un PR ajeno, en todas sus carpetas.
- La API de quien pide recorta lo que le muestra a la persona y tiene un tope diario de pedidos por cuenta.

### Agente → el mundo

Cruza: el proceso `claude` de cada corrida y todo lo que lance.

- Toda tarea con herramientas corre sellada o con acciones: un entorno armado desde cero, sin el `.env` de ronin.
- Cada corrida del agente corre con un usuario propio, que no comparte con otra corrida y que se limpia al terminar (sus procesos, su HOME, sus archivos temporales). `/data`, los certificados de Docker y el socket de Tailscale le quedan cerrados. Los clones de los otros repos, también. Sin esos usuarios (una instalación a mano que no los configuró), ningún agente arranca.
- Un agente sale a Internet por un proxy de ronin, uno por proceso, que anota los sitios que no están en la lista de su repo. La lista la cambia solo un admin. En un repo que bloquea (los nuevos, y los que un admin cambió), el proxy rechaza los demás sitios y las direcciones internas, y sin proxy el agente no arranca. En los demás, solo avisa. Con Docker, una regla de red (`agent-net`) no les deja a esos agentes otra salida que el proxy, tampoco al DNS ni a la base de datos; ronin la comprueba antes de cada agente, y sin ella no arranca. **Límites:** la app de una preview y `agent.setup` salen sin restricción; un sitio permitido puede recibir lo que el agente le mande; los puertos de la propia máquina siguen a su alcance; un checkout que ya existía al prender el bloqueo usa el proxy, pero no la regla de red, hasta que se renueva; y no se aplica en un runner de otra máquina ni, la regla de red, en una instalación a mano.
- El agente no recibe ningún token de GitHub, trabaje ronin como una App, con una cuenta propia o con la del dev. Lo que lee se lo pide a ronin, que solo hace lecturas y pone la credencial: una corrida, de su repo; el chat, de los repos que ve quien escribe, y del tablero, lo que esa persona ve. Las rutas que se pueden leer son una lista: los secretos, las variables, los webhooks y la configuración de un repo no están. Lo que escribe en el chat por esas APIs es otra lista, más corta: va con la cuenta y los permisos de quien lo pidió, y aprobar, mergear, el código, los workflows, los ajustes y el equipo no están. Una corrida solo escribe por ahí un comentario general, en su propio PR y si la pidió una persona. **Límite:** una etiqueta puede lanzar un workflow del repo que la espera, como cuando la pone esa persona. En un runner de otra máquina, el token con que git trae el código lo tiene el runner, no el agente: dura una hora y solo lee ese repo. Sin una GitHub App que lo haga, el runner no recibe corridas; el token con que ronin escribe no sale del nodo central.
- Los comandos de un agente no se limitan con una lista: lo contienen su usuario, el proxy de salida y que no tiene credenciales. **Preguntar** los corre en una copia del código con un usuario propio, que no abre el taller donde trabaja una corrida. Las excepciones, con una lista: el compañero de un pull request al responder, que lee el taller mismo, y las conversaciones de una instalación sin usuarios de agente.
- El prompt le llega al agente por su entrada estándar, nunca como argumento del proceso: los argumentos los puede leer cualquier otro usuario de la máquina.
- Las escrituras en GitHub las pide el agente como acciones (`ronin-act`) a un servidor por corrida que escucha solo en local, con un bearer aleatorio, valida cada llamada y solo responde a procesos de esa corrida.
- Lo que un agente publica (un comentario, un issue, la descripción de un PR) no puede traer una imagen de otro sitio, que quien abre la página iría a buscar allá, ni lo que por su forma es una credencial: ronin rechaza la acción y le dice por qué. Una descripción conserva las imágenes que ya tenía. En lo que un pedido, una reunión o un reporte dejan para publicar, la imagen queda como enlace y la credencial se quita. El texto se lee con un parser de Markdown, no por su aspecto.
- El agente no habla con Docker. Los servicios de una tarea usan el compose de la rama base.
- Ninguna corrida recibe el token de una persona.

### Código del agente → `main`

Cruza: lo que escribió un agente, cuando se mergea.

- ronin mergea solo con una aprobación de quien tiene permiso de escritura en el repo, y esa aprobación vale para el código que esa persona vio. Con otro código hay que aprobar de nuevo. Se conserva si ronin solo movió la rama a una base más nueva y el resultado es idéntico; ante la duda, no.
- Nadie aprueba un pull request antes de que exista su código, tampoco al decidir un pedido.
- Si la review interna falla, el auto-merge espera a que se repita o a que una persona apruebe sabiéndolo.
- El merge va siempre atado al commit que se comprobó: si entra otro en el medio, GitHub lo rechaza.
- **Límite:** en los alcances que un admin pone en aprobación tácita o libre, ronin aprueba su propio cambio si pasa los controles y la review interna. Es una decisión por aplicación y alcance, y viene apagada.

### Internet → API pública

Cruzan: GitHub con los webhooks y cualquiera en Internet.

- El listener público solo conoce los webhooks: ninguna ruta del tablero, de los pedidos ni de administración se alcanza desde ahí. Sin webhooks, no se abre.
- El cuerpo de un webhook tiene un tope de tamaño (25 MB, el de GitHub) y de tiempo, y los que se leen a la vez, un tope en conjunto. Sin una firma con la forma esperada, no se lee.
- Los archivos estáticos no salen de su raíz.

### Tailnet → tablero y previews

Cruzan: el equipo, quien pide con el rol Pedidos, los externos que prueban previews y el código de los PRs que corre como preview.

- Al tablero se entra con una cuenta de ronin (#617): correo y contraseña (scrypt), también quien solo tiene el rol Pedidos. Nadie se registra: un admin da la cuenta y la persona crea su contraseña con un enlace de un solo uso por correo. Los intentos fallidos tienen tope por correo y por IP, y un correo sin cuenta responde igual que una contraseña mal.
- Las contraseñas van con scrypt, con límites de intentos por correo y por IP, y la misma respuesta para un correo que no existe. El intento se cuenta antes de comprobarlo, se comprueban pocas contraseñas a la vez y, con la cola llena, se responde 429.
- La cantidad de correos e IPs que recuerdan esos límites tiene un tope.
- La IP de quien entra sale de `X-Forwarded-For` solo si quien se conecta es un proxy de confianza (`RONIN_TRUSTED_PROXIES`), y se toma la que anotó el proxy, no la que mandó el cliente.
- El enlace para elegir contraseña es aleatorio, se guarda solo su hash, vence a las 24 horas y sirve una vez.
- Quien pide entra a otra API, no a la del tablero, y solo escribe en sus pedidos. Las imágenes se aceptan por sus primeros bytes, con tope de tamaño y cantidad, la extensión la pone el servidor y se sirven con `nosniff` y la CSP del tablero.
- La cookie del tablero va cifrada con AES-256-GCM, `HttpOnly`, `Secure` y `SameSite=Lax`, con el prefijo `__Host-`: solo la pone el host del tablero, para todo el sitio. En el modo personal y en la demo, que van por `http://` en la propia máquina, no lleva ni el prefijo ni `Secure`, porque Safari la descartaría.
- La sesión vive también en el servidor, guardada por el hash de su id. Cada pedido comprueba que siga viva y que la cuenta siga activa y con la misma contraseña: salir, cambiar la contraseña, desactivar la cuenta o sacar a la persona de la lista la terminan en el momento, aunque la cookie siga existiendo. La cookie no lleva ningún token.
- Lo que el tablero hace en GitHub como la persona va con la cuenta de GitHub que ella conectó en «Mis cuentas», sellada en la base con `RONIN_CONNECTIONS_KEY`. Sin conectarla, no se hace.
- Cada pedido mira qué repos ve la persona: con su cuenta de GitHub conectada, los que GitHub le da; sin ella, los que le dio un admin. Cada escritura pasa por los permisos del equipo. Ajustes, Métricas y las cuentas de quienes piden son solo de admins.
- Quien tiene el rol Pedidos (#1467, apagado por defecto; con el ajuste encendido, toda cuenta que no es del equipo y tiene alguna aplicación) entra al tablero sin ser del equipo: su sesión no lleva un usuario, y la atiende una API aparte, que solo tiene sus pedidos, Novedades y sus preferencias de correo. Las rutas del tablero no existen para esa sesión, y un test las recorre todas. Dejar la cuenta sin aplicaciones, desactivarla o apagar el ajuste termina la sesión. El prototipo de sus pedidos es HTML que escribió un agente, servido en el origen del tablero: su CSP no deja correr ningún script de la página ni alcanzar nada de afuera, y solo lo abre quien lo pidió y el equipo que ve el repositorio. Lo escribe un agente sin terminal, en un checkout de un usuario propio.
- El cuerpo de un pedido a la API tiene un tope de tamaño que se aplica mientras llega, además del de cada ruta.
- Lo que no es GET necesita un `Origin` propio, y el tablero sirve una CSP estricta, `frame-ancestors 'none'` y `nosniff`.
- Las previews se publican en un nodo de Tailscale propio, otro host que el del tablero, así que el navegador no les manda las cookies del tablero.
- A los externos la política de la tailnet les abre solo el rango de puertos de las previews, y solo en el nodo de las previews. Al nodo del tablero llega solo el equipo y, si se enciende el rol Pedidos, quien pide con él: para esas personas, lo que las separa del resto del tablero es su rol, no la red.
- La política que recomienda la documentación nombra los puertos que se publican, también para el equipo: el del tablero en su nodo y el rango de las previews en el suyo. **Límite:** la escribe quien administra la tailnet, y ronin no la comprueba. Una que abra todos los puertos deja a su alcance lo que escucha dentro del contenedor.
- Una preview vive una hora, hay a lo sumo dos por repo y se baja al cerrar el PR.
- Las variables que una persona le da a una preview (#1162) van selladas en la base con `RONIN_CONNECTIONS_KEY`, fuera de los respaldos, y se borran al bajarla. No pasan por el agente, ni por mensajes, comentarios o logs, y la API no las devuelve. Las lee el código del PR, que puede mostrarlas o mandarlas: no son para secretos que se usen en otro lado.

### Tablero → GitHub como la persona

- El token de cada persona solo lo usan procesos de ronin, nunca un agente.
- Se guarda cifrado en la base.
- Al quitar a una persona del equipo, ronin borra su token. **Límite:** en GitHub sigue sirviendo hasta que ella lo borre, porque es suyo y puede usarlo en otro lado.
- Un 401 de GitHub termina la sesión, también en el servidor.
- Los logs y los registros de corrida pasan por un redactor que tapa tokens, headers de autorización y valores de variables secretas.

### Máquina → disco

- El `.env` es `600`.
- La clave que cifra las credenciales de la base (`RONIN_CONNECTIONS_KEY`) es propia, distinta de la de las sesiones, y se cambia con `scripts/rotate-key.sh` sin volver a conectar nada. **Límite:** quien tenga una copia vieja de la base y la clave de entonces puede abrir las credenciales de esa copia; esas se cambian en su proveedor.
- La base no publica puertos y no se monta el socket de Docker de la máquina.
- Los logs y los registros de corrida se borran a los 14 días.
- Un servidor se respalda cada día si quien lo mantiene lo habilita (`scripts/backup.sh enable`), cifrado para una clave que no vive en la máquina. El tablero le avisa a un administrador si falla o deja de hacerse. **Límite:** los respaldos quedan en el disco de la misma máquina; llevarlos a otra es de quien la mantiene.

### Cadena de suministro

- Las dependencias van con lockfile e integridad, y se instalan con `--frozen-lockfile`.
- Las imágenes base van por digest y las acciones de GitHub por commit. `test/ci/pinned.test.ts` hace fallar el CI si una queda por tag.
- Dependabot propone cada semana las versiones nuevas, que esperan 7 días desde que salen. Las aprueba una persona.
- El CI revisa las dependencias de producción cuando cambian, y cada lunes: falla con una vulnerabilidad conocida alta o crítica (`audit.yml`).
- Claude Code y Codex van en una versión exacta, con el sha512 de su paquete, y no se actualizan solos. `gh`, en una versión exacta con el sha256 del suyo. Chromium viene de Debian, por sus paquetes firmados.
- La imagen y el instalador de cada versión salen firmados de `publish.yml`. Los scripts comprueban la firma de la imagen al descargarla, si hay un `gh` que pueda; si no, lo dicen. Una guía falsa con otro script queda fuera de lo que se puede impedir: `SECURITY.md` dice cómo reconocerla.
- CI no usa `pull_request_target` ni tiene secretos propios.
- El plugin y las skills van dentro de la imagen y no declaran hooks ni servidores MCP. Los MCP de cada corrida se escriben por corrida, con versiones del lockfile.

### Modo personal

El modo personal ([#503](https://github.com/Oskr814/ronin/issues/503), [guía](https://oskr814.github.io/ronin/operar/modo-personal/)) cambia las fronteras: no hay listener público, y la tailnet solo si el dev la pide. Hay una persona, su máquina y la credencial de GitHub que eligió: un token suyo, el de una cuenta de ronin, o una GitHub App. Lo que este documento dice de la tailnet y del listener público es de una instalación de un equipo.

Cruzan: el dev desde su navegador, los agentes que trabajan lo que delega, y lo que GitHub cuenta de sus repos.

- **El tablero escucha solo en la máquina.** Se publica en su `127.0.0.1`, nunca en la red local, y responde solo a un `Host` de `ronin.localhost`, `localhost` o `127.0.0.1` con su puerto. Desde otra máquina se llega por un túnel SSH, cifrado, o por la tailnet.
- **En la tailnet, solo si el dev lo pide** (`scripts/local.sh tailnet`). Lo publica el Tailscale de la máquina con `tailscale serve`, por HTTPS y nunca con Funnel; ronin sigue en `127.0.0.1` y acepta además ese `Host` (`RONIN_TAILNET_URL`, solo `https`). Quien llega por ahí necesita el mismo enlace. Su cookie es la de un equipo, `__Host-` y `Secure`, y un cambio solo se acepta desde esa misma dirección. Las previews no se publican: en el mismo host que el tablero, el código de un pull request recibiría la sesión.
- **Se entra con un enlace de un solo uso.** Es aleatorio, vence a los 10 minutos, se guarda solo su hash y uno nuevo reemplaza al anterior. Abre la misma sesión que el tablero de un equipo: guardada en el servidor y con su cookie, que aquí se llama `ronin_session`, sin el prefijo `__Host-`. Lo que no es GET no se acepta con un `Origin` de otro sitio.
- **No hay listener público ni webhooks.** ronin le pregunta a GitHub si algo cambió, con esa credencial. Una App creada aquí tampoco tiene webhooks. Nada de Internet llega a la máquina por ronin.
- **La credencial de GitHub queda en la máquina:** se elige en el tablero, y ronin la guarda cifrada en su base con `RONIN_CONNECTIONS_KEY`, que está en `.env.personal` (solo lo lee el dev, `600`). El token de `gh` del dev no se usa ni entra al contenedor: `local.sh` solo le pregunta a `gh` quién es. La base solo se alcanza desde adentro de su compose.
- **Las corridas, aisladas como en un servidor.** Cada una corre con un usuario propio dentro del contenedor, con un Docker propio (Docker-in-Docker). El socket de Docker de la máquina nunca se monta, y el agente no ve los archivos del dev ni el directorio de su cuenta de Claude.
- **Lo de ronin se distingue de lo del dev,** aunque salga de la misma cuenta: ronin anota en su base lo que escribió, y cada commit de un agente lleva la línea `Ronin-Run: <id>`, sin la cual el push se rechaza.
- **ronin trabaja solo lo que el dev delega desde el tablero.** No lee órdenes en comentarios: con la cuenta del dev, quien lo mencione le estaría dando una orden a ronin. No hace reviews de PRs de otros, despliegues ni pedidos.
- **La app de una preview queda en un puerto del `127.0.0.1`** ([#596](https://github.com/Oskr814/ronin/issues/596)), http y sin entrada: ronin la publica con un proxy propio, en el rango `RONIN_PREVIEW_PORTS`, nunca en la red local. Corre el código de un pull request, como en un servidor: dentro del contenedor, con el usuario aislado de la corrida y el Docker propio. Lo que corre en la máquina del dev llega a ella, como a cualquier servidor de desarrollo suyo. Su URL va en `preview.localhost`, otro host que el del tablero: la cookie de la sesión no tiene `Domain`, así que el navegador no se la manda a la app, por cualquiera de sus hosts que el dev haya entrado. Al reiniciar ronin se bajan las que había.
- **Parar no corta lo que corre.** El servidor espera a las corridas en curso, hasta 30 minutos.

Lo que el modo personal todavía no cubre se sigue, como el resto, en el repo privado.

## 4. Riesgos aceptados

- **ronin corre como root, con un Docker privilegiado.** Ejecutar código dentro del proceso de ronin equivale a root en la máquina. Se acepta porque los agentes, que procesan texto externo, no corren como root ni hablan con Docker; lo que se cuida es que no lleguen a hacerlo.
- **En modo personal, con un token del dev, ronin actúa con su cuenta.** Lo que hace en GitHub lo hace él, con los permisos de ese token: uno clásico, el que hace falta para leer los checks, alcanza todos los repos de la cuenta. Con una App, ronin actúa como su bot, solo en los repos donde se instaló. En GitHub no se ve a simple vista qué escribió ronin y qué el dev: lo dicen la base de ronin y, en los commits, el trailer. ronin trabaja solo lo que el dev le delega.
- **La inyección en el prompt no se puede impedir del todo.** Los marcadores y las instrucciones la hacen más difícil, pero un modelo puede seguir un texto externo. Por eso lo que importa es lo que el agente alcanza: sin las credenciales de ronin y con cada escritura validada en código.
- **La respuesta a un pedido puede contar algo del código.** El agente que lo lee tiene el repositorio, y que responda sin código es una instrucción, no un control. Se acepta porque quien pide tiene una cuenta que creó un admin y llega por la tailnet, y porque las credenciales con una forma conocida se quitan antes de que la respuesta salga. **Límite:** una contraseña cualquiera escrita en el código no se reconoce: no debe estar en el repositorio.
- **El bloqueo de la salida a Internet no cierra todas las salidas.** Sus límites están en [Agente → el mundo](#agente--el-mundo). Se aceptan porque la app de una preview y `agent.setup` necesitan sus dependencias y sus servicios, y porque el agente no tiene ningún token de GitHub ni las credenciales de ronin. Lo que puede salir es el código del repo de su corrida y la credencial de su modelo. Se acepta para un repo que bloquea: en uno que solo avisa, el agente llega a cualquier sitio, y conviene prenderlo.

## 5. El diseño de #501 contra este modelo

El diseño de [`INTEGRATIONS.md`](INTEGRATIONS.md) se revisó contra este modelo. Lo que el modelo le pide va como requisitos de su implementación, en el repo privado mientras toque huecos abiertos, y se pasa a este documento al construirse.
