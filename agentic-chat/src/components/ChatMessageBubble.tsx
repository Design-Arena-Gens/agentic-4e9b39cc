import { cn } from '@/lib/utils';
import type { ChatMessage } from '@/lib/types';

export function ChatMessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === 'user';
  const badge =
    message.role === 'assistant'
      ? message.provider?.toUpperCase() ?? 'ASSISTANT'
      : message.role === 'system'
        ? 'SYSTEM'
        : 'YOU';

  return (
    <div
      className={cn('flex w-full gap-3', {
        'justify-end': isUser,
      })}
    >
      <div
        className={cn(
          'max-w-[85%] rounded-2xl border px-4 py-3 text-sm shadow-sm transition-colors',
          {
            'bg-primary text-primary-foreground border-primary/70': isUser,
            'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-100':
              !isUser,
          },
        )}
      >
        <div className="mb-1 text-xs font-semibold uppercase tracking-wide opacity-60">{badge}</div>
        <div className="whitespace-pre-wrap break-words">{message.content}</div>
        {message.streaming ? (
          <div className="mt-2 flex items-center gap-2 text-[10px] uppercase tracking-wider opacity-60">
            Streaming…
            <span className="inline-flex h-2 w-2 animate-pulse rounded-full bg-current" />
          </div>
        ) : null}
        {message.error ? (
          <div className="mt-2 rounded bg-red-500/10 px-3 py-2 text-xs text-red-500">
            {message.error}
          </div>
        ) : null}
      </div>
    </div>
  );
}
