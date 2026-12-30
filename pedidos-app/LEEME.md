# Pedidos de canciones (TikFinity → YouTube → pestaña de Chrome)

La app lee el chat del live desde TikFinity, detecta quién pide una canción (con IA o con reglas), la busca en YouTube y la reproduce **sin guardarla en el disco**. El audio suena **en la pestaña del panel en Chrome**, así que entra por el mismo ruteo que ya usas para Chrome.

- Panel de control: `http://localhost:8787` (se abre solo)
- Overlay para OBS: `http://localhost:8787/overlay.html` (fuente de navegador 1080 × 1920)

## 1. Instalar (una sola vez)

Abre **PowerShell** y pega:

```
winget install OpenJS.NodeJS.LTS yt-dlp.yt-dlp Gyan.FFmpeg DenoLand.Deno
```

Cierra y vuelve a abrir PowerShell para que Windows encuentre los programas nuevos. Deno es necesario porque yt-dlp lo usa para leer YouTube.

## 2. Clave de la IA (opcional, pero recomendada)

1. Entra a https://platform.claude.com, crea una cuenta y carga crédito en **Billing → Buy credits**. Es prepago: cuando se acaba el saldo, la IA deja de responder y no quedas debiendo nada. **No actives la recarga automática.**
2. En **API keys**, crea una clave y cópiala.
3. Abre la app una vez con `iniciar.bat`: crea `config.json`. Ciérrala, abre `config.json` con el Bloc de notas y pega la clave entre las comillas de `"claveAnthropic": ""`.

La clave queda **solo en tu PC**: `config.json` no se sube al repo. Si alguna vez sospechas algo, bórrala en la consola y crea otra.

Si no pones clave, la app usa reglas: detecta "pon …", "toca …", "ponme …", "quiero escuchar …" y `!cancion …`.

## 3. Sonido

La música suena en la pestaña del panel (`http://localhost:8787/`) en Chrome, por la salida de audio que Chrome ya tiene ruteada.

1. Deja esa pestaña abierta durante el live (puede quedar atrás de otras).
2. La primera vez que la abres, Chrome pide un clic: aparece el botón **🔊 Clic para activar el sonido**.
3. Arriba, **🔊 Sonido en esta pestaña** dice dónde suena. Si abres el panel en dos pestañas, desmarca una (si no, sonaría doble). El overlay de OBS nunca reproduce audio.

## 4. Usarla en el live

1. Abre TikFinity como siempre.
2. Doble clic en `iniciar.bat`. Deja esa ventana abierta: cerrarla apaga la app.
3. En OBS agrega la fuente de navegador `http://localhost:8787/overlay.html` (1080 × 1920). Usa el mismo lienzo y el mismo ancho de columna que cola-overlay (por defecto en el lugar de su columna de colas). Para moverla usa `?x=335&y=334` (en las unidades de cola-overlay), `?max=6` para la cantidad de filas y `?ancho=96` para el ancho. Para ocultar la parte de "Sonando" usa `?sonando=0` o desmarca "Sonando en el overlay" en el panel.

### En el panel
- ✎ y "+ pedido" abren una ventanita dentro del panel (ya no la del navegador, que congelaba la pestaña y cortaba el audio). **Las correcciones se recuerdan** en `correcciones.json`: si otra persona escribe el mismo mensaje (o la IA saca la misma búsqueda mal), se busca directo lo que corregiste. Si corriges una del repertorio, se recuerda solo para ese mensaje, no para todos los que pidan esa canción.
- **Cola vacía:** al apretar ▶ sin pedidos (o en reproducción automática cuando se acaba la cola) suena una al azar entre las 40 más pedidas (🎲 Las más pedidas), sin repetir las últimas que sonaron (la mitad de la rotación, entre 10 y 25). Esas no suman a su conteo, así que no cambian cuáles son las más pedidas. Cuántas entran se cambia en el panel (🎲 Rotación, junto a Vaciar cola; se recuerda). `"relleno": false` lo apaga.
- ✕ quita un pedido (y lo anota como falso positivo para mejorar después).
- **Ordenar la cola:** arrastra un pedido desde ⠿ (el número) a otro lugar, o usa ▲▼ para moverlo de a uno. ⬆ lo sube al tope. ✎ corrige lo que se busca en YouTube.
- En la columna del chat, **+ pedido** agrega un mensaje que la IA no detectó.
- **💿 Pistas propias (disco):** los pedidos de DISCO buscan primero tu pista en la raíz de `D:\Discos mp3`: la "sin guitarra", si no la "corto" (por el nombre del archivo: "Ronisch - Ibeliz sin guitarra.mp3", "Juana corto.mp3"…). Si no hay ninguna, se busca en YouTube. En la fila puedes cambiar a la otra versión (💿), a YouTube (🔎 YT) o tocarla tú (🎸 yo). `"carpetaLocal"` y `"estilosLocales"` en config.json lo cambian. La carpeta se revisa al abrir la app y cada 5 minutos; si acabas de agregar una pista, toca **💿 Buscar ahora** (junto a la cola): los pedidos que esperan en la cola también pasan a tu pista nueva.
- **🎼 Afinación:** cada pedido de YouTube se mide mientras espera en la cola (uno por vez, con prioridad baja) y muestra "La 444,6 Hz (+18,2 ¢)". El botón **→ 440** guarda el tono que la corrige, así ya suena afinada. "⚠ cambia a mitad" = la canción cambia de afinación. Solo ve desvíos de hasta ±50 ¢ (medio semitono). Usa Python con librosa: toma el de `notas-ritmo-demo\.venv` si existe; si no, `python` (instálala con `python -m pip install librosa`). `"afinacion": false` en config.json la apaga; `"afinacionSegundos"` (120) cuánto de cada canción escucha.
- **⏪ 10 s / 10 s ⏩** retroceden o adelantan la canción que suena (también en pausa).
- **Manual (normal):** ninguna canción empieza sola. La que toca es la **primera de la cola**: **▶ Reproducir** la toca con el audio de la app; si la tocaste con tu propio backing, **⏭ Saltar (la toqué yo)** la saca de la cola. El ▶ verde de cada fila toca esa canción ahora mismo. Las de "la pones tú" (disco) siempre se cierran con ✓ o ⏭.
- **Las de "la pones tú" (disco):** **🎸 Sonando** (o ▶ Reproducir si es la primera) la pasa a Sonando en el panel y el overlay, sin audio de la app; cuando termines, **⏭ Terminé**. **🔎 YT** la busca en YouTube si prefieres el audio de la app. ✓ la saca de la cola sin pasar por Sonando.
- **Reproducción automática** (casilla arriba): después de ▶ pasa sola a la siguiente; se detiene cuando se acaba la cola o llega una que tocas tú. Al abrir la app siempre empieza en manual.

### Tono (afinación)
- Debajo de "Sonando" están los botones **−1 st / −5 / −1 / +1 / +5 / +1 st** (en centavos; 100 = un semitono; "st" sube o baja un semitono entero, hasta ±12), **432→440** (+32) y **0**.
- El tono cambia **mientras suena**, sin cortar la canción (se oye en aprox. 1 segundo). Esto usa el filtro *rubberband* de ffmpeg, que viene en la versión que instala `winget install Gyan.FFmpeg`. Si tu ffmpeg no lo trae, el cambio igual funciona, pero con un corte cortito.
- El ajuste **se guarda por canción** (`ajustes-tono.json`): la próxima vez que la pidan, suena ya afinada. En la cola aparece "🎚 +32 ¢ guardado".

### Brasas (overlay que sigue la música)
- En OBS: fuente de navegador `http://localhost:8787/brasas.html`, 1080×1920. Es transparente y no tapa nada: partículas de colores de fiesta (cambian lento por todo el arcoíris) que suben según el volumen, el reflector izquierdo y el pulso de la luz de la base con el **bombo**, el reflector derecho con los **toms del patrón** y la **caja** (que además hace una ola), y confeti que revienta desde abajo en los **fills** (los detecta igual que el carril "Fills" del juego de ritmo, con `notas-ritmo-demo\preparar.py`; si ese archivo falta o falla, usa un detector más simple). `?ciclo=24` segundos por vuelta de color, `?color=brasa` vuelve al rojo/dorado, `?reflectores=0` los quita. No reacciona al hi-hat, shakers ni platos.
- **Pista de baile con las luces adentro:** `baile-3d-trajes.html` ya trae estas mismas luces y se conecta sola a esta app: los muñecos bailan al tempo de la canción que suena. Si usas esa pista, quita la fuente de `brasas.html` en OBS (serían las mismas luces dos veces). Esa página recibe la canción que suena y sus golpes, y pregunta qué muñeco usa cada persona; no puede manejar la cola ni ver el chat.
- **Muñeco de mujer o de hombre:** la pista mira siempre el @ y el nombre que se muestra, y reconoce sola los claros. Si son dudosos o se contradicen, la app le pregunta a Claude Haiku (manda el usuario, el nombre y la foto de perfil a Anthropic) **una sola vez por persona** y guarda el resultado en `cuerpos.json`; la foto no se guarda. Lo que la persona elige en el chat (`!ella`, `!él`, `!ropa …`) reemplaza lo guardado. Tú puedes corregir a alguien con `!ella @usuario` o `!él @usuario`. En `config.json`: `"cuerposIA": false` lo apaga y `"cuerposPorDia"` es el máximo de consultas por día (500).
- Cada pedido se analiza mientras espera en la cola, uno por vez y con prioridad baja (como la afinación): primero la versión elegida de cada pedido y después las otras (tu "sin guitarra"/"corto" y la de YouTube), así tiene ritmo elijas la que elijas. En el panel: 🔥 = ritmo listo, ⏳ = analizando. El audio de YouTube va a la memoria y nunca se guarda; tus pistas se leen directo del disco.
- Los ritmos quedan en la carpeta `ritmos/` (un archivo de unos 20 KB por canción, sin audio), **sin límite**: nunca se borra uno, así que una canción repetida (mismo video o mismo archivo) no se vuelve a analizar. Si renombras un archivo de tus pistas, se analiza una vez más. El `ritmos.json` de antes se pasa solo a la carpeta al abrir la app y queda guardado como `ritmos-anterior.json`.
- Separa la batería con Demucs, que ya está en `notas-ritmo-demo\.venv` (usa la GPU unos segundos por canción y luego la suelta). Sin Demucs usa librosa, que es más liviano pero menos preciso.
- Si las chispas se adelantan o se atrasan al sonido: `brasas.html?retraso=150` (en ms; más alto = la animación va más tarde). `?fuerza=0.7` la hace más suave.
- Las canciones que tocas tú (🎸) no tienen audio que seguir: ahí las brasas se apagan. Las que no alcanzaron a analizarse solo muestran brasas suaves, sin golpes.
- Para gastar menos procesador: dibuja a media resolución y a 30 cuadros por segundo (`?calidad=1` y `?fps=60` para la máxima). El análisis de temas nuevos (ritmo y afinación) usa 1 solo núcleo, prioridad mínima, nunca corren los dos a la vez y el ritmo descansa entre pasos tanto como tardó cada uno: tarda más o menos el doble, pero deja el procesador libre a ratos. En config.json: `"ritmoHilos"` (1) para darle más núcleos, `"ritmoPausa"` (1; 0 = sin descanso, 2 = más lento y más liviano).
- `"ritmo": false` en config.json lo apaga; `"ritmoMinutos"` (12) es cuánto de cada canción analiza.

### Repertorio de cola-overlay
- Al abrir, la app lee las listas de `cola-overlay.html` (DISCO, CUMBIA y las que agregues), desde GitHub Pages o desde la copia local si no hay internet. Se vuelven a leer cada 30 minutos, así que las canciones nuevas que subes al repo entran solas.
- Si un comentario se parece lo suficiente a una canción del repertorio ("pon ibeliz porfa", "tratando de vivir de ronisch", "disco 12"), se reconoce al toque, sin preguntarle a la IA, con la misma búsqueda tolerante de cola-overlay.
- **DISCO:** solo se agrega a la lista, marcada "la pones tú", y nunca se busca en YouTube. Cuando la toques, presiona ✓ en el panel para sacarla.
- **CUMBIA:** se busca en YouTube como "banda + canción" y suena sola.
- Para cambiarlo, edita `"repertorioModo"` en `config.json`. Un estilo nuevo (por ejemplo `rock`) es `"lista"` si no lo pones ahí.
- Si alguien pide una canción que ya está en la cola, no se repite: se suma a ese pedido (+1).

### Reglas de la cola
- Si alguien pide otra canción, entra como pedido aparte: nunca reemplaza el que ya tenía (así un falso positivo no borra el pedido real; bórralo tú con ✕). Si repite el mismo pedido, no se duplica. `"reemplazarPedido": true` en config.json vuelve a lo de antes (uno por persona).
- **Sombrero 🎩** (los pedidos con Sombrero van al tope, detrás de otros Sombreros, en orden de llegada):
  - **Un Sombrero = un tema con prioridad.** Lo normal es mandar el Sombrero y después escribir: el tema que escriba en los siguientes 15 minutos entra al tope. Si manda 3 Sombreros, sus próximos 3 temas entran al tope (si ya tenía uno pedido hace menos de 90 s, ese sube con el primero). Si en 2 minutos no escribe nada, cada Sombrero que le quede sube uno de los temas que ya tenía.
  - Arriba de la cola, en amarillo, se ve quién mandó Sombrero y todavía no escribió su pedido (y cuántos minutos le quedan). Cada Sombrero queda anotado en `registros/` (cuándo llegó, y si se usó o venció). Todos los regalos del live van a `registros/regalos-live.jsonl` (quién, qué regalo, monedas): es un solo archivo que se reemplaza en cada live nuevo (tras 60 min sin regalos), así que no crece.
  - Si pidió hace menos de 90 segundos y luego manda el Sombrero, ese pedido sube.
  - Si su pedido es más viejo, se espera 2 minutos a que escriba o repita el pedido. Si no escribe nada, sube el que ya tenía.
- No se repite una canción que sonó en los últimos 60 minutos.
- Máximo 7 minutos por canción. Se saltan los "mix", "1 hora", karaoke, covers y tutoriales, salvo que la persona lo haya pedido así.

### Comandos en el chat (tú y tus moderadores)
`!saltar` · `!pausa` · `!sigue` · `!vol 50` · `!quitar 3` (posición en la cola) · `!borrarcola` · `!musica off` / `!musica on`

## 5. Ajustes en `config.json`
- `loteSegundos` (10) y `loteMaximo` (8): la IA se consulta cuando el mensaje más antiguo lleva 10 s esperando, o antes si ya hay 8 mensajes. Con unos 600 comentarios en 2 horas son unas 300 a 450 consultas, cerca de USD 0,03 por live.
- `catalogoLocal`: lista de bandas o canciones bolivianas que tu público pide, para que la IA no las "corrija" hacia algo famoso. Ejemplo: `["Los Kjarkas - Llorando se fue", "Azul Azul - La bomba"]`.
- `precargar` (true: baja a memoria la siguiente de la cola mientras suena la actual), `pausaEntreCanciones` (segundos de silencio entre canciones en automático), `volumen` (0.7 = 70 %), `normalizar` (iguala el volumen entre canciones), `minutosMaximos` (20 por defecto), `colaMaxima`, `sombreroMinutos`.
- `sombrero`: nombres del regalo tal como llegan de TikFinity.
- `registro`: guarda en `registros/` (texto, muy liviano) los pedidos, los falsos positivos y los que faltaron, para poder medir y mejorar la detección.

## Actualizar la app
Cierra la app y haz doble clic en `actualizar-app.bat`. Baja de GitHub solo los archivos que cambiaron. **No toca** tu `config.json` (con la clave), la cola guardada, los tonos guardados ni los registros.

## Si algo falla
- **Una canción no suena o dice "no se pudo reproducir":** YouTube cambió algo. Ejecuta `actualizar-yt-dlp.bat`. Si yt-dlp dice *"You installed yt-dlp with pip"*, se actualiza con `python -m pip install -U "yt-dlp[default]"` (el .bat ya lo intenta).
- **No se oye:** mira en el panel que diga "🔊 Sonido en esta pestaña" en verde; si sale el botón rojo, haz clic. Revisa también que la pestaña no esté silenciada (clic derecho en la pestaña → "Activar sonido del sitio").
- **El panel dice "TikFinity ✗":** abre TikFinity y espera unos segundos; la app se reconecta sola.

## Ojo con los derechos de la música
Desde 2025, los términos de música de TikTok piden que tengas los derechos de lo que suena en el LIVE. Si no, pueden silenciar o cortar el live, y si se repite, sancionar la cuenta. Además, los términos de YouTube no permiten sacar el audio con herramientas como yt-dlp. Úsala en los ratos de charla, con la música de fondo y a volumen bajo.


## ⭐ Subidas de nivel (donador y club de fans)

El panel anota cada subida de **nivel de donador** (el nivel de regalos de TikTok) y de **nivel del club de fans**, con fecha, hora, minuto del live y el regalo que la provocó. TikTok no avisa la subida: la app compara el nivel que trae cada mensaje o regalo con el último que vio de esa persona (`eventos.json`, se guarda entre lives). La primera vez que ve a alguien solo aprende su nivel. Las que subieron entre lives salen aparte ("fuera del live").

- **Clip (apagado por defecto):** el live sale por TikTok Live Studio y OBS no graba el chat, así que la app no se conecta a OBS. Se anotan la hora y el chat de ese momento. Para volver a usarlo pon `"eventosClip": true` en config.json; en OBS activa Ajustes → Salida → **Búfer de repetición** (5 min recomendado). La app se conecta al WebSocket de OBS (`"obs"`, contraseña en `"obsClave"` o escribiéndola en el panel) y guarda un clip 20 s después del regalo (`"eventosClipDespues"`). `"eventosClipClub": false` = sin clip para el club. "Probar clip" revisa que funcione.
- **Grabación completa:** si OBS está grabando, se anota en qué minuto de la grabación quedó el momento.
- **Ver con chat:** abre el clip (o la grabación en ese minuto) con el chat de ese momento encima y un cartel de la subida; "Exportar video con chat" lo baja como video.
- **Excel:** baja la lista en CSV.
- `"eventos": false` lo apaga.
