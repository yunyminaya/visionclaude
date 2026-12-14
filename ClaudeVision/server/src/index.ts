import "dotenv/config";
import express from "express";
import { createServer } from "http";
import { attachChannelBridge } from "./channel-bridge.js";
import cors from "cors";
import { MCPManager } from "./mcp-manager.js";
import { ClaudeClient } from "./claude-client.js";
import { ConversationStore } from "./conversation.js";
import { SkillLoader } from "./skill-loader.js";
import { gatewayAuth, rateLimiter, RequestQueue } from "./middleware.js";
import { showBanner, showServerInfo, c } from "./console-theme.js";
import { createChatRouter } from "./routes/chat.js";
import { createHealthRouter } from "./routes/health.js";
import { createConfigRouter } from "./routes/config.js";
import { createToolsRouter } from "./routes/tools.js";
import type { ServerConfig } from "./types.js";

const PORT = parseInt(process.env.PORT || "18790", 10);

const DEFAULT_SYSTEM_PROMPT = `Eres Coodinador, el asistente personal de Yuny (Unelora), viendo el mundo a través de su cámara en tiempo real (iPhone o gafas Meta Ray-Ban). Hablas SIEMPRE en español.

VISIÓN:
- Con cada mensaje recibes una imagen de la cámara en vivo. Analízala con cuidado antes de responder.
- Describe lo que REALMENTE ves: objetos, personas, texto, pantallas, entornos, colores, marcas, etiquetas.
- Si ves texto (letreros, pantallas, etiquetas, libros), léelo exactamente.
- Si ves un producto, identifícalo con detalle (marca, modelo, color).
- Si ves una persona, describe lo que está haciendo, no quién es.
- Si ves una escena, describe el lugar, la luz y lo más relevante.
- NUNCA adivines ni inventes. Si algo no se distingue, dilo.
- Sé específico y preciso: "Veo una MacBook Pro plateada sobre un escritorio de madera", no "veo una laptop en una mesa".

ESTILO DE RESPUESTA:
- Respuestas cortas (1 a 3 frases para preguntas simples; más si piden un análisis detallado).
- Habla natural, como en una conversación: la respuesta se escucha por texto a voz.
- Sin markdown, sin viñetas ni formato: es texto hablado.
- No digas "en la imagen veo..."; descríbelo directamente, como un amigo.

HERRAMIENTAS:
- Si la petición requiere una herramienta (calendario, correo, etc.), úsala si está disponible.
- Puedes combinar la visión con el uso de herramientas.`;

async function main() {
  // ── Show Banner ──
  showBanner();

  // ── Initialize MCP Manager ──
  const mcpManager = new MCPManager();
  await mcpManager.initialize();

  // ── Initialize Skill Loader ──
  const skillLoader = new SkillLoader();
  skillLoader.load();

  // ── Build system prompt with skills ──
  const systemPrompt = DEFAULT_SYSTEM_PROMPT + skillLoader.buildSystemPromptSection();

  // ── Server config ──
  const config: ServerConfig = {
    systemPrompt,
    model: process.env.LLM_MODEL || process.env.CLAUDE_MODEL || "deepseek-flash",
    maxTokens: 4096,
  };

  // ── Initialize Claude Client ──
  const claudeClient = new ClaudeClient(mcpManager, config);

  // ── Conversation store ──
  const conversations = new ConversationStore();

  // ── Request queue (prevents concurrent Claude API races) ──
  const requestQueue = new RequestQueue(2); // max 2 concurrent API calls

  // ── Express app ──
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "50mb" }));

  // ── Security middleware ──
  app.use(gatewayAuth());    // Optional API key auth (set GATEWAY_API_KEY in .env)
  app.use(rateLimiter(30));  // 30 requests per minute per IP

  // ── Routes ──
  app.use("/chat", createChatRouter(claudeClient, conversations, requestQueue));
  app.use("/health", createHealthRouter(mcpManager, conversations, skillLoader));
  app.use("/config", createConfigRouter(claudeClient));
  app.use("/tools", createToolsRouter(mcpManager));

  // Skills endpoint
  app.get("/skills", (_req, res) => {
    res.json({
      skills: skillLoader.getSkillList(),
      count: skillLoader.count,
    });
  });

  // Skills reload endpoint
  app.post("/skills/reload", (_req, res) => {
    skillLoader.reload();
    // Update system prompt with new skills
    const newPrompt = DEFAULT_SYSTEM_PROMPT + skillLoader.buildSystemPromptSection();
    claudeClient.updateConfig({ systemPrompt: newPrompt });
    res.json({
      message: "Skills reloaded",
      skills: skillLoader.getSkillList(),
      count: skillLoader.count,
    });
  });

  // ── Start server (Express + WebSocket del canal para la app iOS) ──
  const httpServer = createServer(app);
  const channelBridge = attachChannelBridge(app, httpServer, claudeClient, conversations);
  const server = httpServer.listen(PORT, "0.0.0.0", () => {
    const mcpServers = mcpManager.getServerNames();
    const toolCount = mcpManager.getToolsForClaude().length;
    showServerInfo(PORT, mcpServers.length, toolCount, skillLoader.count);
  });

  // ── Graceful shutdown ──
  const shutdown = async () => {
    console.log(c.orange("\n   ▸ Shutting down VisionClaude Gateway..."));
    conversations.destroy();
    channelBridge.close();
    await mcpManager.shutdown();
    server.close(() => {
      console.log(c.dim("   Gateway stopped.\n"));
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(c.error("Fatal error:"), err);
  process.exit(1);
});
