import { NextRequest } from 'next/server';
import { spawn } from 'node:child_process';
import { z } from 'zod';

const schema = z.object({
  query: z.string().min(1),
  root: z.string().optional(),
  maxResults: z.number().int().positive().max(200).optional(),
});

export async function POST(req: NextRequest) {
  let parsed;
  try {
    const data = await req.json();
    parsed = schema.parse(data);
  } catch (error) {
    return new Response(JSON.stringify({ error: 'Invalid request', details: String(error) }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { query, root, maxResults } = parsed;

  const command = 'rg';
  const args = ['--json', '--max-count', String(maxResults ?? 50), query, root ?? '.'];

  try {
    const results = await runSearch(command, args);
    return new Response(JSON.stringify(results), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    return new Response(
      JSON.stringify({
        error: 'Search failed',
        details: String(error),
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    );
  }
}

async function runSearch(command: string, args: string[]) {
  return new Promise<unknown[]>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    const errorChunks: Buffer[] = [];

    child.stdout.on('data', (data) => {
      chunks.push(data as Buffer);
    });

    child.stderr.on('data', (data) => {
      errorChunks.push(data as Buffer);
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      if (code !== 0 && code !== 1) {
        reject(Buffer.concat(errorChunks).toString('utf8'));
        return;
      }

      const payload = Buffer.concat(chunks).toString('utf8');
      const lines = payload.split('\n').filter(Boolean);
      const items: unknown[] = [];
      for (const line of lines) {
        try {
          items.push(JSON.parse(line));
        } catch {
          items.push({ type: 'log', message: line });
        }
      }
      resolve(items);
    });
  });
}
