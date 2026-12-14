// Tipos locales (adaptado por Coodinador: sin dependencia de Anthropic)

// ── Chat API ──

export interface ChatRequest {
  text: string;
  images?: string[]; // base64 JPEG strings
  conversation_id?: string;
}

export interface ToolCallResult {
  name: string;
  result: unknown;
}

export interface ChatResponse {
  text: string;
  tool_calls: ToolCallResult[];
  conversation_id: string;
}

// ── Config API ──

export interface ConfigUpdate {
  system_prompt?: string;
  model?: string;
  max_tokens?: number;
}

export interface ServerConfig {
  systemPrompt: string;
  model: string;
  maxTokens: number;
}

// ── MCP ──

export interface MCPServerConfig {
  // Local stdio server
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  // Remote HTTP/SSE server
  url?: string;
  headers?: Record<string, string>;
}

export interface MCPConfigFile {
  mcpServers: Record<string, MCPServerConfig>;
}

// Claude Desktop config format
export interface ClaudeDesktopConfig {
  mcpServers?: Record<string, MCPServerConfig>;
}

export interface DiscoveredTool {
  serverName: string;
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

// ── Conversation (formato de bloques tipo Anthropic que usa el historial) ──

export interface MessageParam {
  role: "user" | "assistant";
  content: any;
}
export type ContentBlock = any;
export type ToolUseBlock = any;
export type ToolResultBlockParam = any;
export interface Tool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}
