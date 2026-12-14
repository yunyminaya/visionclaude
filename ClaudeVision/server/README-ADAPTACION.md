# Adaptación de VisionClaude para Coodinador (Unelora)

Este servidor Gateway fue adaptado para hablar con **Coodinador** usando el mismo modelo de IA
(DeepSeek-V4.1-Flash, `deepseek-flash`, con visión) a través de su API compatible con OpenAI,
en lugar de la API de Anthropic/Claude.

## Qué cambió

- `src/claude-client.ts`: ya no usa `@anthropic-ai/sdk`; llama a `${LLM_BASE_URL}/chat/completions`
  con `fetch` (formato OpenAI, imágenes como `image_url` data URL, bucle de herramientas MCP en
  formato `tool_calls`).
- `src/types.ts`: tipos locales, sin depender de los tipos de Anthropic.
- `src/index.ts`: prompt de sistema en español con la identidad de **Coodinador**; modelo por
  defecto `deepseek-flash`.
- `.env.example`: variables `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`.
- `package.json`: se quitó la dependencia `@anthropic-ai/sdk`.

## Configuración (.env)

```
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=<clave de DeepSeek>
LLM_MODEL=deepseek-flash
PORT=18790
```

La clave de DeepSeek es la misma que usa Coodinador en Unelora
(instancia `openai-compat-deepseek`). El archivo `.env` está en `.gitignore`.

## Arrancar

```bash
cd ClaudeVision/server
npm install --include=dev
npm run build
npm start
```

El panel/servidor queda en `http://localhost:18790`. La app del iPhone y las gafas se conectan
igual que antes (misma API `/chat`, `/health`, `/config`, `/tools`, `/skills`).

## Prueba realizada

- `POST /chat` con una imagen JPEG real y el texto "¿Qué ves en esta imagen? Responde en una frase."
- Respuesta 200 en español describiendo correctamente la imagen (ventilador blanco, pared morada,
  tablet, estantes), sin usar Anthropic.

## Pendiente para usarlo con las gafas

1. Instalar y compilar la app iOS (`ClaudeVision/ios`) en un Mac con Xcode 15+ y un iPhone físico iOS 17+.
2. Configurar la app con la IP del Mac, puerto 18790 y el token del canal (modo Channel) o apuntar
   al Gateway (modo Gateway, este servidor).
3. Para Meta Ray-Ban: modo desarrollador de las gafas y cuenta de desarrollador de Meta.

## Puente para la app iPhone / gafas Meta (modo canal)

La app iOS siempre intenta el **modo canal** por WebSocket (`/ws?token=...`). Para que
funcione contra Coodinador sin Claude Code, se añadió `src/channel-bridge.ts` al gateway:

- `GET /ws` — WebSocket con el mismo protocolo del canal (`status`, `thinking`, `reply`).
- `POST /upload` — multipart con `id`, `text`, `source`, `image` (frames grandes).
- `POST /message` — texto simple por JSON.
- `GET /token` — solo desde localhost, muestra el token del canal.
- `GET /local-ip` — IPs LAN del Mac para ponerlas como Host en la app.

El token se lee de `VISIONCLAUDE_TOKEN` o se genera y guarda en
`~/.claude/channels/visionclaude/.channel-token`. En la app iOS:
Ajustes → Host (IP del Mac), Puerto `18790`, Channel Token (el de `/token`), Connect.

### Gafas Meta Ray-Ban
1. App Meta AI en el iPhone → emparejar gafas → Ajustes → tus gafas → Modo desarrollador ON → reiniciar gafas.
2. developers.meta.com → crear app → Wearables → iOS (Team ID + Bundle ID `com.claudevision.app`) → versión → release channel.
3. Mac con Xcode 15+: construir `ClaudeVision/ios` en un iPhone físico (incluye el SDK `meta-wearables-dat-ios` por SPM).
4. En la app: Connect Glasses via Meta AI → aprobar en Meta AI → Camera Source → Meta Ray-Ban.

### Prueba realizada
- WebSocket `/ws` con token + imagen base64 → `reply` en español describiendo la foto.
- `POST /upload` multipart (como la app) → 204 y `reply` en español.
