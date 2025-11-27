import { NextRequest } from 'next/server';
import { z } from 'zod';

const encoder = new TextEncoder();

const messageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant']),
  content: z.string(),
});

const toolDefinitionSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  parameters: z.record(z.string(), z.unknown()).optional(),
});

const requestSchema = z.object({
  provider: z.enum(['ollama', 'lmstudio']),
  endpoint: z.string().url().optional(),
  model: z.string().min(1),
  messages: z.array(messageSchema).min(1),
  options: z
    .object({
      temperature: z.number().optional(),
      top_p: z.number().optional(),
      max_tokens: z.number().optional(),
      presence_penalty: z.number().optional(),
      frequency_penalty: z.number().optional(),
      stream: z.boolean().optional(),
      stop: z.array(z.string()).optional(),
      format: z.enum(['json']).optional(),
    })
    .optional(),
  tools: z.array(toolDefinitionSchema).optional(),
  toolChoice: z.string().optional(),
});

type ProviderRequest = z.infer<typeof requestSchema>;

export async function POST(req: NextRequest) {
  let parsed: ProviderRequest;
  try {
    const body = await req.json();
    parsed = requestSchema.parse(body);
  } catch (error) {
    return new Response(JSON.stringify({ error: 'Invalid request', details: String(error) }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { provider, model, messages, options, endpoint, tools, toolChoice } = parsed;
  const stream = options?.stream ?? true;

  try {
    const upstream = await forwardToProvider({
      provider,
      model,
      messages,
      options,
      endpoint,
      tools,
      toolChoice,
      stream,
    });

    return new Response(upstream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Transfer-Encoding': 'chunked',
      },
    });
  } catch (error) {
    return new Response(JSON.stringify({ error: 'Provider error', details: String(error) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

async function forwardToProvider(params: ProviderRequest & { stream: boolean }) {
  const { provider, endpoint, model, messages, options, tools, toolChoice, stream } = params;

  const upstreamEndpoint =
    endpoint ??
    (provider === 'ollama'
      ? 'http://127.0.0.1:11434/api/chat'
      : 'http://127.0.0.1:1234/v1/chat/completions');

  if (provider === 'ollama') {
    const requestBody = {
      model,
      messages,
      stream: true,
      options: {
        temperature: options?.temperature,
        top_p: options?.top_p,
        num_predict: options?.max_tokens,
        presence_penalty: options?.presence_penalty,
        frequency_penalty: options?.frequency_penalty,
        stop: options?.stop,
        format: options?.format,
      },
      tools,
    };

    const response = await fetch(upstreamEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    if (!response.ok || !response.body) {
      throw new Error(`Ollama responded with ${response.status}`);
    }

    const reader = response.body.getReader();

    return new ReadableStream({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
          controller.close();
          return;
        }

        const decoded = new TextDecoder().decode(value);
        const chunks = decoded.split(/\r?\n/).filter(Boolean);

        for (const chunk of chunks) {
          try {
            const payload = JSON.parse(chunk);
            if (payload?.message?.content) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: 'delta', token: payload.message.content })}\n\n`,
                ),
              );
            }
            if (payload?.done) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
            }
            if (payload?.context) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ type: 'context', value: payload.context })}\n\n`,
                ),
              );
            }
          } catch (error) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ type: 'log', message: String(error) })}\n\n`),
            );
          }
        }
      },
      cancel() {
        reader.cancel();
      },
    });
  }

  const payload: Record<string, unknown> = {
    model,
    messages,
    stream,
    temperature: options?.temperature,
    top_p: options?.top_p,
    max_tokens: options?.max_tokens,
    presence_penalty: options?.presence_penalty,
    frequency_penalty: options?.frequency_penalty,
    stop: options?.stop,
    tools,
  };

  if (options?.format === 'json') {
    payload.response_format = { type: 'json_object' };
  }

  if (toolChoice) {
    payload.tool_choice = toolChoice;
  }

  const response = await fetch(upstreamEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok || !response.body) {
    const error = await response.text();
    throw new Error(`LM Studio responded with ${response.status}: ${error}`);
  }

  if (!stream) {
    const result = await response.json();
    return new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'result',
              message: result.choices?.[0]?.message ?? null,
            })}\n\n`,
          ),
        );
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
        controller.close();
      },
    });
  }

  const reader = response.body.getReader();
  const textDecoder = new TextDecoder();

  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
        controller.close();
        return;
      }

      const chunk = textDecoder.decode(value);
      const lines = chunk.split('\n').map((line) => line.trim()).filter(Boolean);

      for (const line of lines) {
        if (line === 'data: [DONE]') {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'done' })}\n\n`));
          continue;
        }

        if (!line.startsWith('data: ')) {
          continue;
        }

        const json = line.replace(/^data:\s*/, '');
        try {
          const payload = JSON.parse(json);
          const delta = payload.choices?.[0]?.delta;
          if (delta?.content) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: 'delta', token: delta.content })}\n\n`,
              ),
            );
          }
          if (delta?.role) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ type: 'role', value: delta.role })}\n\n`,
              ),
            );
          }
        } catch (error) {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ type: 'log', message: String(error) })}\n\n`),
          );
        }
      }
    },
    cancel() {
      reader.cancel();
    },
  });
}
