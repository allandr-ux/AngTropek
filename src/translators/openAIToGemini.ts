/**
 * Lightweight translator between OpenAI Chat Completions and Gemini generateContent,
 * enabling OpenAI-protocol clients (DeepSeek Harness, Cursor, etc.) to use
 * Gemini CLI OAuth (cloudcode-pa.googleapis.com) seamlessly.
 */

import crypto from 'node:crypto';
import { sanitizeSchemaForGemini } from './anthropicToGemini.js';

interface OpenAIMessage {
  role: 'system' | 'developer' | 'user' | 'assistant' | 'tool';
  content?: string | Array<{ type: string; text?: string }>;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

function extractText(content: OpenAIMessage['content']): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  return content
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text!)
    .join('\n');
}

export function openAIToGeminiRequest(
  body: Record<string, unknown>,
): Record<string, unknown> {
  const messages = (body.messages as OpenAIMessage[] | undefined) ?? [];
  const systemTexts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];
  const toolCallIdToName = new Map<string, string>();

  for (const msg of messages) {
    if (msg.role === 'system' || msg.role === 'developer') {
      const txt = extractText(msg.content);
      if (txt) systemTexts.push(txt);
      continue;
    }

    if (msg.role === 'tool') {
      const fnName = (msg.tool_call_id && toolCallIdToName.get(msg.tool_call_id)) || 'tool';
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: fnName,
              response: { content: extractText(msg.content) },
            },
          },
        ],
      });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: unknown[] = [];
      const txt = extractText(msg.content);
      if (txt) parts.push({ text: txt });
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          toolCallIdToName.set(tc.id, tc.function.name);
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
          } catch {
            args = {};
          }
          parts.push({
            functionCall: { name: tc.function.name, args },
            thoughtSignature: 'skip_thought_signature_validator',
          });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
      continue;
    }

    const txt = extractText(msg.content);
    if (txt) contents.push({ role: 'user', parts: [{ text: txt }] });
  }

  const req: Record<string, unknown> = { contents };
  if (systemTexts.length > 0) {
    req.systemInstruction = { parts: [{ text: systemTexts.join('\n\n') }] };
  }

  const generationConfig: Record<string, unknown> = {};
  if (typeof body.temperature === 'number') generationConfig.temperature = body.temperature;
  if (typeof body.top_p === 'number') generationConfig.topP = body.top_p;
  const maxTokens =
    typeof body.max_completion_tokens === 'number'
      ? body.max_completion_tokens
      : typeof body.max_tokens === 'number'
        ? body.max_tokens
        : undefined;
  if (typeof maxTokens === 'number') generationConfig.maxOutputTokens = maxTokens;
  if (Object.keys(generationConfig).length > 0) {
    req.generationConfig = generationConfig;
  }

  const tools = body.tools as OpenAITool[] | undefined;
  if (Array.isArray(tools) && tools.length > 0) {
    req.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          ...(t.function.parameters
            ? { parameters: sanitizeSchemaForGemini(t.function.parameters) }
            : {}),
        })),
      },
    ];
  }

  return req;
}

export function geminiToOpenAIResponse(
  gemini: {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          thought?: boolean;
          functionCall?: { name: string; args?: Record<string, unknown> };
        }>;
      };
      finishReason?: string;
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  },
  model: string,
): Record<string, unknown> {
  const parts = gemini.candidates?.[0]?.content?.parts ?? [];
  const textParts: string[] = [];
  const toolCalls: Array<Record<string, unknown>> = [];

  for (const part of parts) {
    if (!part.thought && typeof part.text === 'string') {
      textParts.push(part.text);
    } else if (part.functionCall) {
      toolCalls.push({
        id: `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
        type: 'function',
        function: {
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        },
      });
    }
  }

  return {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: textParts.join('') || (toolCalls.length > 0 ? null : ''),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      },
    ],
    usage: {
      prompt_tokens: gemini.usageMetadata?.promptTokenCount ?? 0,
      completion_tokens: gemini.usageMetadata?.candidatesTokenCount ?? 0,
      total_tokens: gemini.usageMetadata?.totalTokenCount ?? 0,
    },
  };
}

export function createGeminiToOpenAIStream(
  upstreamBody: ReadableStream<Uint8Array>,
  model: string,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const created = Math.floor(Date.now() / 1000);
  let buffer = '';
  let sentRole = false;
  let toolIndex = 0;
  const reader = upstreamBody.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({
                id,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              })}\n\ndata: [DONE]\n\n`,
            ),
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
            const parsed = JSON.parse(payload) as {
              candidates?: Array<{
                content?: {
                  parts?: Array<{
                    text?: string;
                    thought?: boolean;
                    functionCall?: { name: string; args?: Record<string, unknown> };
                  }>;
                };
              }>;
            };
            const parts = parsed.candidates?.[0]?.content?.parts ?? [];
            for (const part of parts) {
              if (!part.thought && typeof part.text === 'string') {
                const delta: Record<string, unknown> = { content: part.text };
                if (!sentRole) {
                  delta.role = 'assistant';
                  sentRole = true;
                }
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id,
                      object: 'chat.completion.chunk',
                      created,
                      model,
                      choices: [{ index: 0, delta, finish_reason: null }],
                    })}\n\n`,
                  ),
                );
              } else if (part.functionCall) {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({
                      id,
                      object: 'chat.completion.chunk',
                      created,
                      model,
                      choices: [
                        {
                          index: 0,
                          delta: {
                            ...(sentRole ? {} : { role: 'assistant' }),
                            tool_calls: [
                              {
                                index: toolIndex++,
                                id: `call_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`,
                                type: 'function',
                                function: {
                                  name: part.functionCall.name,
                                  arguments: JSON.stringify(part.functionCall.args ?? {}),
                                },
                              },
                            ],
                          },
                          finish_reason: null,
                        },
                      ],
                    })}\n\n`,
                  ),
                );
                sentRole = true;
              }
            }
          } catch {
            // Ignore malformed SSE lines
          }
        }
      }
    },
    cancel() {
      reader.cancel().catch(() => undefined);
    },
  });
}
