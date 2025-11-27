import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { NextRequest } from 'next/server';
import { z } from 'zod';

const execAsync = promisify(exec);

const schema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  timeout: z.number().int().positive().optional(),
  confirm: z.boolean().default(false),
});

export async function POST(req: NextRequest) {
  let parsed;
  try {
    const json = await req.json();
    parsed = schema.parse(json);
  } catch (error) {
    return new Response(
      JSON.stringify({ error: 'Invalid request payload', details: String(error) }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }

  if (!parsed.confirm) {
    return new Response(
      JSON.stringify({
        error: 'Command execution blocked',
        details: 'Set confirm=true to acknowledge the risks.',
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    );
  }

  try {
    const { stdout, stderr } = await execAsync(parsed.command, {
      cwd: parsed.cwd,
      timeout: parsed.timeout ?? 60_000,
      env: {
        ...process.env,
        LANG: 'en_US.UTF-8',
      },
      maxBuffer: 10 * 1024 * 1024,
    });

    return new Response(JSON.stringify({ stdout, stderr }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (error) {
    if (error instanceof Error) {
      const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
      return new Response(
        JSON.stringify({
          error: err.message,
          stdout: err.stdout ?? '',
          stderr: err.stderr ?? '',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return new Response(JSON.stringify({ error: 'Unknown execution failure' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
