/**
 * Bidirectional translator between the Anthropic Messages API (/v1/messages)
 * and the Google Gemini generateContent / streamGenerateContent API.
 * Enables Claude Desktop (Gateway inference mode) and Anthropic SDK clients
 * to run on Google Gemini and AI Studio keys.
 */

import crypto from 'node:crypto';

export interface AnthropicTextBlock {
  type: 'text';
  text: string;
}

export interface AnthropicImageBlock {
  type: 'image';
  source: {
    type: 'base64';
    media_type: string;
    data: string;
  };
}

export interface AnthropicToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AnthropicToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content?: string | Array<{ type: string; text?: string }>;
  is_error?: boolean;
}

export interface AnthropicThinkingBlock {
  type: 'thinking';
  thinking: string;
}

export type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | AnthropicThinkingBlock
  | { type: string; [key: string]: unknown };

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}

export interface AnthropicMessagesRequest {
  model: string;
  messages: AnthropicMessage[];
  system?: string | Array<{ type: string; text?: string }>;
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  stop_sequences?: string[];
  stream?: boolean;
  tools?: AnthropicTool[];
  tool_choice?:
    | { type: 'auto' | 'any' | 'none' }
    | { type: 'tool'; name: string };
  thinking?: {
    type: 'enabled' | 'disabled';
    budget_tokens?: number;
  };
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  thought_signature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
}

const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const MAX_SIGNATURE_CACHE = 5000;
const thoughtSignatureCache = new Map<string, string>();

export function cacheThoughtSignature(toolUseId: string, signature: string): void {
  if (thoughtSignatureCache.size >= MAX_SIGNATURE_CACHE) {
    const oldestKey = thoughtSignatureCache.keys().next().value;
    if (oldestKey) thoughtSignatureCache.delete(oldestKey);
  }
  thoughtSignatureCache.set(toolUseId, signature);
}

export function getCachedThoughtSignature(toolUseId: string): string | undefined {
  return thoughtSignatureCache.get(toolUseId);
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

const UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$defs',
  'definitions',
  'additionalProperties',
  'default',
  'examples',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'propertyNames',
  'patternProperties',
  'const',
]);

/**
 * Strips JSON Schema keywords that Gemini's function declaration validator rejects.
 */
export function sanitizeSchemaForGemini(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(sanitizeSchemaForGemini);
  }
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  const input = schema as Record<string, unknown>;
  const output: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(input)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue;

    // Gemini expects a single string type rather than JSON Schema type arrays like ["string", "null"]
    if (key === 'type' && Array.isArray(value)) {
      const nonNull = value.find((v) => v !== 'null');
      output[key] = nonNull ?? 'string';
      continue;
    }

    output[key] = sanitizeSchemaForGemini(value);
  }

  return output;
}

function extractSystemText(
  system: AnthropicMessagesRequest['system'],
): string | undefined {
  if (!system) return undefined;
  if (typeof system === 'string') return system;
  const text = system
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text!)
    .join('\n\n');
  return text || undefined;
}

function extractToolResultContent(block: AnthropicToolResultBlock): string {
  if (!block.content) return '';
  if (typeof block.content === 'string') return block.content;
  return block.content
    .filter((item) => typeof item.text === 'string')
    .map((item) => item.text!)
    .join('\n');
}

export function anthropicToGeminiRequest(
  req: AnthropicMessagesRequest,
): Record<string, unknown> {
  const toolUseIdToName = new Map<string, string>();
  const contents: GeminiContent[] = [];

  for (const msg of req.messages) {
    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    const parts: GeminiPart[] = [];

    if (typeof msg.content === 'string') {
      if (msg.content) parts.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block.type === 'text' && typeof block.text === 'string') {
          parts.push({ text: block.text });
        } else if (
          block.type === 'image' &&
          (block as AnthropicImageBlock).source?.type === 'base64'
        ) {
          const img = block as AnthropicImageBlock;
          parts.push({
            inlineData: {
              mimeType: img.source.media_type,
              data: img.source.data,
            },
          });
        } else if (block.type === 'tool_use') {
          const tu = block as AnthropicToolUseBlock;
          toolUseIdToName.set(tu.id, tu.name);
          const thoughtSignature =
            getCachedThoughtSignature(tu.id) ?? SKIP_THOUGHT_SIGNATURE;
          parts.push({
            functionCall: {
              name: tu.name,
              args: tu.input ?? {},
            },
            thoughtSignature,
          });
        } else if (block.type === 'tool_result') {
          const tr = block as AnthropicToolResultBlock;
          const fnName = toolUseIdToName.get(tr.tool_use_id) ?? 'unknown_tool';
          const textContent = extractToolResultContent(tr);
          parts.push({
            functionResponse: {
              name: fnName,
              response: tr.is_error
                ? { error: textContent || 'Tool execution failed' }
                : { content: textContent },
            },
          });
        }
      }
    }

    if (parts.length > 0) {
      contents.push({ role, parts });
    }
  }

  const body: Record<string, unknown> = { contents };

  const systemText = extractSystemText(req.system);
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }

  const generationConfig: Record<string, unknown> = {};
  if (typeof req.max_tokens === 'number') {
    generationConfig.maxOutputTokens = req.max_tokens;
  }
  if (typeof req.temperature === 'number') {
    generationConfig.temperature = req.temperature;
  }
  if (typeof req.top_p === 'number') {
    generationConfig.topP = req.top_p;
  }
  if (typeof req.top_k === 'number') {
    generationConfig.topK = req.top_k;
  }
  if (Array.isArray(req.stop_sequences) && req.stop_sequences.length > 0) {
    generationConfig.stopSequences = req.stop_sequences;
  }
  if (req.thinking?.type === 'enabled') {
    const rawBudget = req.thinking.budget_tokens;
    const clampedBudget =
      typeof rawBudget === 'number'
        ? Math.min(24576, Math.max(512, Math.trunc(rawBudget)))
        : undefined;
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(typeof clampedBudget === 'number'
        ? { thinkingBudget: clampedBudget }
        : {}),
    };
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }

  if (Array.isArray(req.tools) && req.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          ...(t.description ? { description: t.description } : {}),
          ...(t.input_schema
            ? { parameters: sanitizeSchemaForGemini(t.input_schema) }
            : {}),
        })),
      },
    ];
  }

  if (req.tool_choice) {
    if (req.tool_choice.type === 'auto') {
      body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    } else if (req.tool_choice.type === 'any') {
      body.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
    } else if (req.tool_choice.type === 'none') {
      body.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
    } else if (req.tool_choice.type === 'tool') {
      body.toolConfig = {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: [req.tool_choice.name],
        },
      };
    }
  }

  return body;
}

function mapFinishReason(
  finishReason: string | undefined,
  hasToolUse: boolean,
): 'end_turn' | 'max_tokens' | 'tool_use' | 'refusal' {
  if (hasToolUse) return 'tool_use';
  switch (finishReason) {
    case 'MAX_TOKENS':
      return 'max_tokens';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
      return 'refusal';
    default:
      return 'end_turn';
  }
}

export function geminiToAnthropicResponse(
  gemini: GeminiResponse,
  model: string,
): Record<string, unknown> {
  const candidate = gemini.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const content: Array<Record<string, unknown>> = [];
  let hasToolUse = false;

  for (const part of parts) {
    if (part.thought && typeof part.text === 'string') {
      content.push({ type: 'thinking', thinking: part.text });
    } else if (typeof part.text === 'string') {
      content.push({ type: 'text', text: part.text });
    } else if (part.functionCall) {
      hasToolUse = true;
      const toolId = `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
      const sig = part.thoughtSignature ?? part.thought_signature;
      if (sig) {
        cacheThoughtSignature(toolId, sig);
      }
      content.push({
        type: 'tool_use',
        id: toolId,
        name: part.functionCall.name,
        input: part.functionCall.args ?? {},
      });
    }
  }

  if (content.length === 0) {
    content.push({ type: 'text', text: '' });
  }

  return {
    id: `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: mapFinishReason(candidate?.finishReason, hasToolUse),
    stop_sequence: null,
    usage: {
      input_tokens: gemini.usageMetadata?.promptTokenCount ?? 0,
      output_tokens: gemini.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Transforms an upstream Gemini SSE stream into an Anthropic Messages SSE stream.
 */
export function createGeminiToAnthropicStream(
  upstreamBody: ReadableStream<Uint8Array>,
  model: string,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const messageId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;

  let buffer = '';
  let started = false;
  let blockIndex = -1;
  let activeBlockType: 'text' | 'thinking' | null = null;
  let hasToolUse = false;
  let lastFinishReason: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;

  const closeActiveBlock = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (activeBlockType !== null) {
      controller.enqueue(
        encoder.encode(
          formatSseEvent('content_block_stop', {
            type: 'content_block_stop',
            index: blockIndex,
          }),
        ),
      );
      activeBlockType = null;
    }
  };

  const ensureStarted = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (started) return;
    started = true;
    controller.enqueue(
      encoder.encode(
        formatSseEvent('message_start', {
          type: 'message_start',
          message: {
            id: messageId,
            type: 'message',
            role: 'assistant',
            model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: inputTokens,
              output_tokens: 0,
            },
          },
        }),
      ),
    );
  };

  const processChunkJson = (
    chunk: GeminiResponse,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) => {
    if (chunk.usageMetadata) {
      inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
      outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
    }

    ensureStarted(controller);

    const candidate = chunk.candidates?.[0];
    if (candidate?.finishReason) {
      lastFinishReason = candidate.finishReason;
    }

    const parts = candidate?.content?.parts ?? [];
    for (const part of parts) {
      if (part.thought && typeof part.text === 'string') {
        if (activeBlockType !== 'thinking') {
          closeActiveBlock(controller);
          blockIndex += 1;
          activeBlockType = 'thinking';
          controller.enqueue(
            encoder.encode(
              formatSseEvent('content_block_start', {
                type: 'content_block_start',
                index: blockIndex,
                content_block: { type: 'thinking', thinking: '' },
              }),
            ),
          );
        }
        controller.enqueue(
          encoder.encode(
            formatSseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: blockIndex,
              delta: { type: 'thinking_delta', thinking: part.text },
            }),
          ),
        );
      } else if (typeof part.text === 'string') {
        if (activeBlockType !== 'text') {
          closeActiveBlock(controller);
          blockIndex += 1;
          activeBlockType = 'text';
          controller.enqueue(
            encoder.encode(
              formatSseEvent('content_block_start', {
                type: 'content_block_start',
                index: blockIndex,
                content_block: { type: 'text', text: '' },
              }),
            ),
          );
        }
        controller.enqueue(
          encoder.encode(
            formatSseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: blockIndex,
              delta: { type: 'text_delta', text: part.text },
            }),
          ),
        );
      } else if (part.functionCall) {
        hasToolUse = true;
        closeActiveBlock(controller);
        blockIndex += 1;
        const toolId = `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
        const sig = part.thoughtSignature ?? part.thought_signature;
        if (sig) {
          cacheThoughtSignature(toolId, sig);
        }

        controller.enqueue(
          encoder.encode(
            formatSseEvent('content_block_start', {
              type: 'content_block_start',
              index: blockIndex,
              content_block: {
                type: 'tool_use',
                id: toolId,
                name: part.functionCall.name,
                input: {},
              },
            }),
          ),
        );

        controller.enqueue(
          encoder.encode(
            formatSseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: blockIndex,
              delta: {
                type: 'input_json_delta',
                partial_json: JSON.stringify(part.functionCall.args ?? {}),
              },
            }),
          ),
        );

        controller.enqueue(
          encoder.encode(
            formatSseEvent('content_block_stop', {
              type: 'content_block_stop',
              index: blockIndex,
            }),
          ),
        );
      }
    }
  };

  const reader = upstreamBody.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          ensureStarted(controller);
          closeActiveBlock(controller);
          controller.enqueue(
            encoder.encode(
              formatSseEvent('message_delta', {
                type: 'message_delta',
                delta: {
                  stop_reason: mapFinishReason(lastFinishReason, hasToolUse),
                  stop_sequence: null,
                },
                usage: {
                  output_tokens: outputTokens,
                },
              }),
            ),
          );
          controller.enqueue(
            encoder.encode(formatSseEvent('message_stop', { type: 'message_stop' })),
          );
          controller.close();
          return;
        }

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as GeminiResponse;
            processChunkJson(parsed, controller);
          } catch {
            // Ignore malformed or partial SSE lines
          }
        }
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });
}
