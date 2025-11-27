'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { nanoid } from 'nanoid';

import { ChatSettingsPanel } from '@/components/ChatSettingsPanel';
import { ChatMessageBubble } from '@/components/ChatMessageBubble';
import { PROVIDERS, getProviderConfig } from '@/lib/providers';
import type { ChatMessage, ChatSettings } from '@/lib/types';
import { cn } from '@/lib/utils';
import { getSocket } from '@/lib/socket-client';
import {
  createSpeechRecognition,
  speak,
  type SpeechRecognitionResultList,
} from '@/lib/voice';

const initialSystemMessage: ChatMessage = {
  id: 'system',
  role: 'system',
  content: 'Agentic Control Center ready. Configure your local providers, speak, or type to begin.',
  createdAt: Date.now(),
};

type StreamEvent =
  | { type: 'delta'; token: string }
  | { type: 'done' }
  | { type: 'log'; message: string }
  | { type: 'context'; value: unknown }
  | { type: 'role'; value: string }
  | { type: 'result'; message: { role: string; content: string } | null };

type RipgrepMatch = {
  type: 'match';
  data: {
    path: { text: string };
    lines: { text: string };
    line_number: number;
  };
};

type RipgrepMessage = RipgrepMatch | { type: string; [key: string]: unknown };

const isRipgrepMatch = (entry: RipgrepMessage): entry is RipgrepMatch =>
  entry.type === 'match';

type ToolPanelState = {
  command: string;
  searchQuery: string;
  searchResults: RipgrepMessage[];
  isRunningCommand: boolean;
  commandOutput: { stdout: string; stderr: string } | null;
};

const defaultSettings: ChatSettings = {
  provider: 'ollama',
  model: 'llama3.1',
  endpoint: getProviderConfig('ollama')?.defaultEndpoint ?? 'http://127.0.0.1:11434/api/chat',
  temperature: 0.6,
  topP: 0.9,
  maxTokens: 2048,
  presencePenalty: 0,
  frequencyPenalty: 0,
  stream: true,
  enableSystemCommands: false,
  autoSpeak: false,
};

export default function Home() {
  const [messages, setMessages] = useState<ChatMessage[]>([initialSystemMessage]);
  const [input, setInput] = useState('');
  const [settings, setSettings] = useState<ChatSettings>(defaultSettings);
  const [logs, setLogs] = useState<string[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [recognitionActive, setRecognitionActive] = useState(false);
  const recognitionRef = useRef<ReturnType<typeof createSpeechRecognition> | null>(null);
  const [toolState, setToolState] = useState<ToolPanelState>({
    command: '',
    searchQuery: '',
    searchResults: [],
    isRunningCommand: false,
    commandOutput: null,
  });

  useEffect(() => {
    fetch('/api/socket').catch((error) => {
      console.warn('Socket bootstrap failed', error);
    });

    const socket = getSocket();
    if (!socket) return;

    const onMessage = (payload: ChatMessage) => {
      setMessages((prev) => {
        if (prev.find((item) => item.id === payload.id)) return prev;
        return [...prev, payload];
      });
    };

    const onLog = (payload: { message: string }) => {
      setLogs((prev) => [`[${new Date().toLocaleTimeString()}] ${payload.message}`, ...prev]);
    };

    socket.on('broadcast-message', onMessage);
    socket.on('system-log', onLog);
    socket.emit('system-log', { message: 'Client connected' });

    return () => {
      socket.off('broadcast-message', onMessage);
      socket.off('system-log', onLog);
    };
  }, []);

  const broadcastMessage = useCallback((message: ChatMessage) => {
    const socket = getSocket();
    if (!socket) return;
    socket.emit('broadcast-message', message);
  }, []);

  const updateAssistantMessage = useCallback((id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) =>
      prev.map((message) => {
        if (message.id !== id) return message;
        return { ...message, ...patch };
      }),
    );
  }, []);

  const handleStream = useCallback(
    async (history: ChatMessage[], userMessage: ChatMessage) => {
      setIsStreaming(true);
      const assistantId = nanoid();
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        streaming: true,
        provider: settings.provider,
      };

      setMessages((prev) => [...prev, userMessage, assistantMessage]);
      broadcastMessage(userMessage);

      const body = {
        provider: settings.provider,
        model: settings.model,
        endpoint: settings.endpoint,
        messages: buildProviderMessages(history, userMessage),
        options: {
          temperature: settings.temperature,
          top_p: settings.topP,
          max_tokens: settings.maxTokens,
          presence_penalty: settings.presencePenalty,
          frequency_penalty: settings.frequencyPenalty,
          stream: settings.stream,
        },
      };

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });

        if (!response.ok || !response.body) {
          const errorText = await response.text();
          updateAssistantMessage(assistantId, {
            error: `Chat bridge failed: ${errorText}`,
            streaming: false,
          });
          setIsStreaming(false);
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let aggregated = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          const events = parseEvents(chunk);
          for (const event of events) {
            handleStreamEvent(event, assistantId, (delta) => {
              aggregated += delta;
              updateAssistantMessage(assistantId, { content: aggregated });
            });
          }
        }

        updateAssistantMessage(assistantId, { streaming: false });
        setIsStreaming(false);
        broadcastMessage({
          ...assistantMessage,
          content: aggregated,
          streaming: false,
          createdAt: Date.now(),
        });

        if (settings.autoSpeak && aggregated.trim().length > 0) {
          speak(aggregated);
        }
      } catch (error) {
        updateAssistantMessage(assistantId, {
          error: `Failed to reach provider: ${String(error)}`,
          streaming: false,
        });
        setIsStreaming(false);
      }
    },
    [broadcastMessage, settings, updateAssistantMessage],
  );

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!input.trim() || isStreaming) return;

      const userMessage: ChatMessage = {
        id: nanoid(),
        role: 'user',
        content: input.trim(),
        createdAt: Date.now(),
      };
      setInput('');
      const history = messages.filter((message) => message.role !== 'system');
      await handleStream(history, userMessage);
    },
    [handleStream, input, isStreaming, messages],
  );

  const handleVoiceToggle = useCallback(() => {
    if (recognitionActive) {
      recognitionRef.current?.stop();
      setRecognitionActive(false);
      return;
    }

    if (!recognitionRef.current) {
      recognitionRef.current = createSpeechRecognition();
    }

    const recognition = recognitionRef.current;
    if (!recognition) {
      setLogs((prev) => [
        `[${new Date().toLocaleTimeString()}] Voice API not available in this browser`,
        ...prev,
      ]);
      return;
    }

    recognition.onresult = (event) => {
      const results = Array.from(event.results as SpeechRecognitionResultList);
      const transcript = results
        .map((result) => result[0]?.transcript ?? '')
        .join(' ');
      setInput((prev) => `${prev ? `${prev} ` : ''}${transcript}`.trim());
    };

    recognition.onerror = (event) => {
      setLogs((prev) => [`[${new Date().toLocaleTimeString()}] Voice error: ${event.error}`, ...prev]);
      setRecognitionActive(false);
    };

    recognition.onend = () => {
      setRecognitionActive(false);
    };

    recognition.start();
    setRecognitionActive(true);
  }, [recognitionActive]);

  const handleSettingsChange = useCallback((patch: Partial<ChatSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleRunCommand = useCallback(async () => {
    if (!settings.enableSystemCommands || !toolState.command.trim()) return;
    setToolState((prev) => ({ ...prev, isRunningCommand: true, commandOutput: null }));

    const response = await fetch('/api/system', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: toolState.command,
        confirm: true,
      }),
    });

    const json = await response.json();
    if (!response.ok) {
      setToolState((prev) => ({
        ...prev,
        isRunningCommand: false,
        commandOutput: { stdout: json.stdout ?? '', stderr: json.error ?? json.stderr ?? '' },
      }));
      return;
    }

    setToolState((prev) => ({
      ...prev,
      isRunningCommand: false,
      commandOutput: { stdout: json.stdout, stderr: json.stderr },
    }));
  }, [settings.enableSystemCommands, toolState.command]);

  const handleSearch = useCallback(async () => {
    if (!toolState.searchQuery.trim()) return;
    setToolState((prev) => ({ ...prev, searchResults: [] }));

    const response = await fetch('/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: toolState.searchQuery }),
    });

    const payload = await response.json();
    if (!response.ok) {
      const message =
        payload && typeof payload === 'object' && 'error' in payload
          ? String(payload.error)
          : 'Unknown error';
      setLogs((prev) => [
        `[${new Date().toLocaleTimeString()}] Search failed: ${message}`,
        ...prev,
      ]);
      return;
    }

    if (!Array.isArray(payload)) {
      setLogs((prev) => [
        `[${new Date().toLocaleTimeString()}] Unexpected search payload: ${JSON.stringify(payload)}`,
        ...prev,
      ]);
      return;
    }

    setToolState((prev) => ({ ...prev, searchResults: payload as RipgrepMessage[] }));
  }, [toolState.searchQuery]);

  const providerBadge = useMemo(() => {
    const provider = PROVIDERS.find((item) => item.id === settings.provider);
    return provider ? `${provider.label} · ${settings.model}` : settings.model;
  }, [settings]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-white to-indigo-100 dark:from-slate-950 dark:via-slate-900 dark:to-indigo-950">
      <main className="mx-auto grid min-h-screen max-w-7xl gap-6 px-6 py-12 lg:grid-cols-[360px_1fr] lg:px-12">
        <div className="order-2 space-y-6 lg:order-1">
          <ChatSettingsPanel settings={settings} onChange={handleSettingsChange} />
          <aside className="space-y-4 rounded-3xl border border-zinc-200/70 bg-white/60 p-6 shadow-lg backdrop-blur dark:border-zinc-800 dark:bg-black/60">
            <header className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Local Tools</h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Search your workspace and execute approved actions.
                </p>
              </div>
            </header>

            <div className="grid gap-4">
              <label className="grid gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
                Ripgrep Search
                <div className="flex gap-2">
                  <input
                    className="flex-1 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900"
                    value={toolState.searchQuery}
                    onChange={(event) =>
                      setToolState((prev) => ({ ...prev, searchQuery: event.target.value }))
                    }
                    placeholder="Search code or notes locally"
                  />
                  <button
                    type="button"
                    onClick={handleSearch}
                    className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Search
                  </button>
                </div>
              </label>

              {toolState.searchResults.length > 0 ? (
                <div className="max-h-48 overflow-y-auto rounded-2xl border border-zinc-200/70 bg-white/70 p-3 text-xs text-zinc-700 shadow-inner dark:border-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-200">
                  {toolState.searchResults.map((entry, index) => {
                    if (!isRipgrepMatch(entry)) return null;
                    return (
                      <div key={`${entry.data?.path?.text}-${entry.data?.line_number}-${index}`}>
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-500 dark:text-indigo-300">
                          {entry.data?.path?.text}:{entry.data?.line_number}
                        </div>
                        <pre className="whitespace-pre-wrap break-words rounded-lg bg-zinc-100/80 px-3 py-2 font-mono text-[11px] leading-relaxed dark:bg-zinc-800/80">
                          {entry.data?.lines?.text?.trim()}
                        </pre>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            <div className="grid gap-3">
              <label className="grid gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
                Local Command
                <textarea
                  className="min-h-[90px] w-full rounded-2xl border border-zinc-200 bg-white px-3 py-3 text-sm shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  placeholder='Example: ls -la or python3 scripts/analyse.py'
                  value={toolState.command}
                  onChange={(event) =>
                    setToolState((prev) => ({ ...prev, command: event.target.value }))
                  }
                  disabled={!settings.enableSystemCommands}
                />
              </label>
              <button
                type="button"
                onClick={handleRunCommand}
                disabled={!settings.enableSystemCommands || toolState.isRunningCommand}
                className={cn(
                  'rounded-xl bg-gradient-to-r from-rose-500 to-orange-500 px-4 py-2 text-sm font-semibold text-white shadow',
                  {
                    'opacity-40': !settings.enableSystemCommands,
                  },
                )}
              >
                {toolState.isRunningCommand ? 'Running…' : 'Execute Command'}
              </button>
              {toolState.commandOutput ? (
                <div className="space-y-2 rounded-2xl border border-zinc-200/70 bg-white/70 p-3 text-xs text-zinc-700 shadow-inner dark:border-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-200">
                  <div>
                    <h3 className="font-semibold uppercase tracking-wider text-[11px] text-emerald-500 dark:text-emerald-300">
                      STDOUT
                    </h3>
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
                      {toolState.commandOutput.stdout || '—'}
                    </pre>
                  </div>
                  <div>
                    <h3 className="font-semibold uppercase tracking-wider text-[11px] text-rose-500 dark:text-rose-300">
                      STDERR
                    </h3>
                    <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">
                      {toolState.commandOutput.stderr || '—'}
                    </pre>
                  </div>
                </div>
              ) : null}
            </div>
          </aside>
        </div>

        <section className="order-1 flex flex-col gap-6 rounded-3xl border border-zinc-200/70 bg-white/70 p-6 shadow-2xl backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/60 lg:order-2">
          <header className="flex flex-col gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-2xl font-semibold text-zinc-900 dark:text-zinc-50">
                  Agentic Chat Console
                </h1>
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  Voice-enabled, real-time collaboration with your local AI stack.
                </p>
              </div>
              <span className="rounded-full bg-indigo-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-widest text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300">
                {providerBadge}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-widest text-zinc-400 dark:text-zinc-500">
              <StatusPill active>Realtime Socket</StatusPill>
              <StatusPill active={settings.stream}>Streaming</StatusPill>
              <StatusPill active={recognitionActive}>Listening</StatusPill>
              <StatusPill active={settings.enableSystemCommands} tone="danger">
                Shell Access
              </StatusPill>
            </div>
          </header>

          <div className="flex flex-1 flex-col gap-4 overflow-hidden lg:flex-row">
            <div className="flex flex-1 flex-col justify-between gap-4">
              <div className="flex-1 space-y-4 overflow-y-auto pr-2">
                {messages.map((message) => (
                  <ChatMessageBubble key={message.id} message={message} />
                ))}
                <div ref={(node) => node?.scrollIntoView({ behavior: 'smooth', block: 'end' })} />
              </div>
              <form
                onSubmit={handleSubmit}
                className="flex flex-col gap-3 rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-inner dark:border-zinc-800 dark:bg-zinc-950/80"
              >
                <textarea
                  className="min-h-[120px] w-full resize-y rounded-xl border border-zinc-200 bg-white px-4 py-3 text-sm leading-relaxed text-zinc-800 shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  placeholder="Ask anything, describe an action, or dictate with your voice…"
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  disabled={isStreaming}
                />
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-400">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleVoiceToggle}
                      className={cn(
                        'inline-flex items-center gap-2 rounded-full px-3 py-1 font-semibold uppercase tracking-widest transition-colors',
                        recognitionActive
                          ? 'bg-rose-500 text-white shadow'
                          : 'bg-zinc-200 text-zinc-700 hover:bg-zinc-300 dark:bg-zinc-800 dark:text-zinc-200',
                      )}
                    >
                      {recognitionActive ? 'Stop Voice' : 'Start Voice'}
                    </button>
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                      <span>Ready</span>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={!input.trim() || isStreaming}
                    className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2 text-sm font-semibold uppercase tracking-wide text-primary-foreground shadow transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isStreaming ? 'Streaming…' : 'Send'}
                  </button>
                </div>
              </form>
            </div>

            <aside className="flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 p-4 text-xs text-zinc-600 shadow-inner dark:border-zinc-800 dark:bg-zinc-950/80 dark:text-zinc-300">
              <header className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider">Activity Log</span>
                <button
                  type="button"
                  className="text-[11px] font-semibold uppercase tracking-wider text-indigo-500 hover:text-indigo-400"
                  onClick={() => setLogs([])}
                >
                  Clear
                </button>
              </header>
              <div className="flex-1 space-y-2 overflow-y-auto">
                {logs.length === 0 ? (
                  <p className="text-[11px] text-zinc-400">No events yet.</p>
                ) : (
                  logs.map((entry, index) => <p key={index}>{entry}</p>)
                )}
              </div>
            </aside>
          </div>
        </section>
      </main>
    </div>
  );
}

function buildProviderMessages(history: ChatMessage[], userMessage: ChatMessage) {
  const mapped = history.map((item) => ({
    role: item.role,
    content: item.content,
  }));
  return [...mapped, { role: userMessage.role, content: userMessage.content }];
}

function parseEvents(payload: string): StreamEvent[] {
  const lines = payload.split('\n').map((line) => line.trim());
  const events: StreamEvent[] = [];
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const json = line.replace(/^data:\s*/, '');
    if (!json) continue;
    try {
      const event = JSON.parse(json) as StreamEvent;
      events.push(event);
    } catch (error) {
      events.push({ type: 'log', message: `Unable to parse stream chunk: ${String(error)}` });
    }
  }
  return events;
}

function handleStreamEvent(
  event: StreamEvent,
  assistantId: string,
  onDelta: (token: string) => void,
) {
  switch (event.type) {
    case 'delta':
      onDelta(event.token);
      break;
    case 'result':
      if (event.message?.content) {
        onDelta(event.message.content);
      }
      break;
    case 'log':
      console.debug(`[chat-stream] ${assistantId}`, event.message);
      break;
    case 'context':
    case 'role':
    case 'done':
    default:
      break;
  }
}

function StatusPill({
  children,
  active,
  tone = 'default',
}: {
  children: ReactNode;
  active?: boolean;
  tone?: 'default' | 'danger';
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold',
        active
          ? tone === 'danger'
            ? 'bg-rose-500/15 text-rose-500'
            : 'bg-emerald-500/15 text-emerald-500'
          : 'bg-zinc-200/60 text-zinc-400 dark:bg-zinc-800/60 dark:text-zinc-500',
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-current' : 'bg-gray-400')} />
      {children}
    </span>
  );
}
