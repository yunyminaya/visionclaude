// Adaptado por Coodinador (Unelora): usa una API compatible con OpenAI
// (por defecto DeepSeek, el mismo modelo de Coodinador) en lugar de Anthropic.

import type { MCPManager } from "./mcp-manager.js";
import type {
  MessageParam,
  ServerConfig,
  ToolCallResult,
} from "./types.js";

const MAX_TOOL_ITERATIONS = 10;

type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | OpenAIContentPart[] | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

function toOpenAIContent(content: unknown): string | OpenAIContentPart[] {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return JSON.stringify(content);

  const parts: OpenAIContentPart[] = [];
  for (const block of content as Array<Record<string, any>>) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push({ type: "text", text: block.text });
    } else if (
      block.type === "image" &&
      block.source?.type === "base64" &&
      block.source?.data
    ) {
      const mediaType = block.source.media_type || "image/jpeg";
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mediaType};base64,${block.source.data}` },
      });
    } else if (block.type === "tool_result") {
      const text =
        typeof block.content === "string"
          ? block.content
          : JSON.stringify(block.content ?? "");
      parts.push({ type: "text", text });
    }
  }

  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}

export class ClaudeClient {
  private mcpManager: MCPManager;
  private config: ServerConfig;

  constructor(mcpManager: MCPManager, config: ServerConfig) {
    this.mcpManager = mcpManager;
    this.config = config;
  }

  updateConfig(updates: Partial<ServerConfig>): void {
    Object.assign(this.config, updates);
  }

  getConfig(): ServerConfig {
    return { ...this.config };
  }

  private get baseUrl(): string {
    return (process.env.LLM_BASE_URL || "https://api.deepseek.com").replace(
      /\/+$/,
      ""
    );
  }

  private get apiKey(): string {
    const key = process.env.LLM_API_KEY || process.env.DEEPSEEK_API_KEY;
    if (!key) {
      throw new Error(
        "Falta LLM_API_KEY (o DEEPSEEK_API_KEY) en el entorno del servidor."
      );
    }
    return key;
  }

  private get model(): string {
    return (
      this.config.model ||
      process.env.LLM_MODEL ||
      process.env.CLAUDE_MODEL ||
      "deepseek-flash"
    );
  }

  async chat(
    history: MessageParam[],
    text: string,
    images?: string[]
  ): Promise<{ responseText: string; toolCalls: ToolCallResult[] }> {
    const messages: OpenAIMessage[] = [
      { role: "system", content: this.config.systemPrompt },
    ];

    for (const m of history as Array<Record<string, any>>) {
      if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
      const content = toOpenAIContent(m.content);
      if (
        (typeof content === "string" && content.length === 0) ||
        (Array.isArray(content) && content.length === 0)
      ) {
        continue;
      }
      messages.push({ role: m.role, content });
    }

    const userContent: OpenAIContentPart[] = [];
    if (images && images.length > 0) {
      for (const base64 of images) {
        userContent.push({
          type: "image_url",
          image_url: { url: `data:image/jpeg;base64,${base64}` },
        });
      }
    }
    if (text) userContent.push({ type: "text", text });
    messages.push({
      role: "user",
      content:
        userContent.length === 1 && userContent[0].type === "text"
          ? userContent[0].text
          : userContent,
    });

    const tools = this.mcpManager.getToolsForClaude().map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description || "",
        parameters: (t.input_schema as Record<string, unknown>) || {
          type: "object",
          properties: {},
        },
      },
    }));

    const allToolCalls: ToolCallResult[] = [];
    let currentMessages = messages;

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: this.config.maxTokens || 2048,
          messages: currentMessages,
          ...(tools.length > 0 ? { tools } : {}),
        }),
      });

      const raw = await res.text();
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error(`Respuesta no válida del modelo (${res.status}): ${raw.slice(0, 300)}`);
      }
      if (!res.ok) {
        throw new Error(
          `Error del modelo (${res.status}): ${data?.error?.message || raw.slice(0, 300)}`
        );
      }

      const message: any = data.choices?.[0]?.message;
      if (!message) throw new Error("El modelo no devolvió ningún mensaje.");

      const toolCalls = message.tool_calls as
        | Array<{ id: string; function: { name: string; arguments: string } }>
        | undefined;

      if (!toolCalls || toolCalls.length === 0) {
        return {
          responseText: typeof message.content === "string" ? message.content : "",
          toolCalls: allToolCalls,
        };
      }

      currentMessages = [
        ...currentMessages,
        {
          role: "assistant",
          content: message.content ?? null,
          tool_calls: toolCalls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: { name: tc.function.name, arguments: tc.function.arguments },
          })),
        },
      ];

      for (const tc of toolCalls) {
        console.log(`[Coodinador] Tool call: ${tc.function.name}`);
        let result: unknown;
        try {
          const args = tc.function.arguments
            ? JSON.parse(tc.function.arguments)
            : {};
          result = await this.mcpManager.invokeTool(tc.function.name, args);
        } catch (err) {
          result = {
            error: err instanceof Error ? err.message : "Unknown error",
          };
          console.error(`[Coodinador] Tool error (${tc.function.name}):`, result);
        }
        allToolCalls.push({ name: tc.function.name, result });
        currentMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
    }

    return {
      responseText:
        "Intenté usar varias herramientas y llegué al máximo de pasos. Inténtalo de nuevo con una petición más simple.",
      toolCalls: allToolCalls,
    };
  }
}
