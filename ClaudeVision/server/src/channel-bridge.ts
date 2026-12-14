// Puente compatible con el canal de VisionClaude para la app iOS.
// Añade WebSocket /ws, /upload y /message al gateway adaptado, pero responde
// Coodinador (DeepSeek) en lugar de Claude Code.

import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import type { Server } from "http";
import type { Express, Request } from "express";
import multer from "multer";
import { WebSocketServer, WebSocket } from "ws";
import type { ClaudeClient } from "./claude-client.js";
import type { ConversationStore } from "./conversation.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fieldSize: 200 * 1024 * 1024, fileSize: 200 * 1024 * 1024 },
});

function loadOrCreateToken(): string {
  if (process.env.VISIONCLAUDE_TOKEN) return process.env.VISIONCLAUDE_TOKEN;
  const dir = path.join(os.homedir(), ".claude", "channels", "visionclaude");
  const file = path.join(dir, ".channel-token");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing.length >= 16) return existing;
  } catch {
    // no existe todavía
  }
  const token = crypto.randomBytes(16).toString("hex");
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, token, { mode: 0o600 });
  } catch (err) {
    console.error("[ChannelBridge] No pude guardar el token:", err);
  }
  return token;
}

function isAuthorized(req: Request, token: string): boolean {
  if (process.env.VISIONCLAUDE_TOKEN && token === "") return true;
  const auth = req.headers.authorization;
  if (auth === `Bearer ${token}`) return true;
  const url = new URL(req.url, "http://localhost");
  return url.searchParams.get("token") === token;
}

interface IncomingMessage {
  id?: string;
  text?: string;
  source?: string;
  image?: string; // base64
}

export function attachChannelBridge(
  app: Express,
  httpServer: Server,
  claudeClient: ClaudeClient,
  conversations: ConversationStore
): { token: string; close: () => void } {
  const token = loadOrCreateToken();
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();
  let seq = 0;
  let queue: Promise<void> = Promise.resolve();
  const nextId = () => `vc${Date.now()}-${++seq}`;

  const broadcast = (payload: Record<string, unknown>) => {
    const data = JSON.stringify(payload);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
  };

  async function processMessage(
    id: string,
    text: string,
    source: string,
    imageBase64?: string
  ): Promise<void> {
    const conversationId = `ios-${source}`;
    const { messages } = conversations.getOrCreate(conversationId);
    try {
      broadcast({ type: "thinking", text: "Mirando..." });
      const { responseText } = await claudeClient.chat(
        messages,
        text || (imageBase64 ? "(imagen de la cámara)" : ""),
        imageBase64 ? [imageBase64] : undefined
      );
      const reply = responseText || "...";
      conversations.append(
        conversationId,
        { role: "user", content: text || "(imagen de la cámara)" },
        { role: "assistant", content: reply }
      );
      broadcast({ type: "reply", id: id || nextId(), text: reply });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[ChannelBridge] Error:", msg);
      broadcast({
        type: "reply",
        id: id || nextId(),
        text: "Perdona, hubo un problema al responder: " + msg,
      });
    }
  }

  function enqueue(
    id: string,
    text: string,
    source: string,
    imageBase64?: string
  ): void {
    queue = queue
      .then(() => processMessage(id, text, source, imageBase64))
      .catch((err) => console.error("[ChannelBridge] queue:", err));
  }

  // ── WebSocket /ws (mismo protocolo que el canal de VisionClaude) ──
  httpServer.on("upgrade", (req, socket, head) => {
    let pathname = "";
    try {
      pathname = new URL(req.url || "", "http://localhost").pathname;
    } catch {
      return;
    }
    if (pathname !== "/ws") return;

    const url = new URL(req.url || "", "http://localhost");
    const authHeader = req.headers.authorization;
    const ok =
      authHeader === `Bearer ${token}` ||
      url.searchParams.get("token") === token;
    if (!ok) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    clients.add(ws);
    console.log(`[ChannelBridge] 📱 iPhone conectado (${clients.size})`);
    ws.send(JSON.stringify({ type: "status", status: "connected" }));

    ws.on("message", (raw: WebSocket.RawData) => {
      try {
        const msg = JSON.parse(raw.toString()) as IncomingMessage;
        const id = msg.id ?? nextId();
        const source = msg.source === "rayban" ? "rayban" : "iphone";
        const text = (msg.text ?? "").trim();
        if (!text && !msg.image) return;
        enqueue(id, text, source, msg.image);
      } catch (err) {
        console.error("[ChannelBridge] WS parse:", err);
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
      console.log(`[ChannelBridge] 📱 iPhone desconectado (${clients.size})`);
    });
  });

  // ── Auth para endpoints HTTP de la app ──
  const requireAuth = (req: Request): boolean => isAuthorized(req, token);

  // ── /upload (multipart, imágenes grandes) ──
  app.post(
    "/upload",
    upload.single("image"),
    (req: Request, res) => {
      if (!requireAuth(req)) {
        res.status(401).json({ error: "unauthorized" });
        return;
      }
      const body = req.body as Record<string, string | undefined>;
      const id = body.id ?? nextId();
      const text = (body.text ?? "").trim();
      const source = body.source === "rayban" ? "rayban" : "iphone";
      const file = req.file;
      const imageBase64 = file?.buffer
        ? file.buffer.toString("base64")
        : undefined;
      res.status(204).end();
      enqueue(id, text, source, imageBase64);
    }
  );

  // ── /message (texto por POST) ──
  app.post("/message", (req, res) => {
    if (!requireAuth(req)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = String(body.id ?? nextId());
    const text = String(body.text ?? "").trim();
    const source = String(body.source ?? "iphone");
    if (!text) {
      res.status(400).json({ error: "missing text" });
      return;
    }
    enqueue(id, text, source);
    res.json({ ok: true, id, clients: clients.size });
  });

  // ── /token solo desde localhost ──
  app.get("/token", (req, res) => {
    const host = req.headers.host ?? "";
    const local = host.startsWith("localhost") || host.startsWith("127.0.0.1");
    if (!local) {
      res.status(403).json({ error: "token only available from localhost" });
      return;
    }
    res.json({ token });
  });

  // ── /local-ip para ayudar a configurar la app ──
  app.get("/local-ip", (_req, res) => {
    const ips: string[] = [];
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] ?? []) {
        if (net.family === "IPv4" && !net.internal) ips.push(net.address);
      }
    }
    res.json({ ips, preferred: ips[0] ?? "unknown" });
  });

  console.log(`[ChannelBridge] 🔐 Token del canal: ${token}`);
  console.log(`[ChannelBridge] 🔌 WebSocket: ws://<IP-del-Mac>:18790/ws?token=<token>`);

  return {
    token,
    close: () => {
      for (const ws of clients) ws.close();
      wss.close();
    },
  };
}
