import { PROVIDERS, getProviderConfig } from '@/lib/providers';
import type { ChatSettings } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useMemo } from 'react';

type Props = {
  settings: ChatSettings;
  onChange: (settings: Partial<ChatSettings>) => void;
};

export function ChatSettingsPanel({ settings, onChange }: Props) {
  const providerConfig = useMemo(
    () => getProviderConfig(settings.provider),
    [settings.provider],
  );

  return (
    <aside className="flex w-full flex-col gap-6 rounded-3xl border border-zinc-200/70 bg-white/60 p-6 shadow-lg backdrop-blur dark:border-zinc-800 dark:bg-black/60">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          Model &amp; Runtime
        </h2>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Select the local provider and tune generation parameters.
        </p>
      </div>

      <div className="grid gap-4">
        <label className="grid gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
          Provider
          <select
            className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            value={settings.provider}
            onChange={(event) =>
              onChange({
                provider: event.target.value as ChatSettings['provider'],
                endpoint:
                  getProviderConfig(event.target.value as ChatSettings['provider'])?.defaultEndpoint ??
                  settings.endpoint,
                model:
                  getProviderConfig(event.target.value as ChatSettings['provider'])?.defaultModel ??
                  settings.model,
              })
            }
          >
            {PROVIDERS.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.label}
              </option>
            ))}
          </select>
          {providerConfig ? (
            <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {providerConfig.description}
            </p>
          ) : null}
        </label>

        <label className="grid gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
          Endpoint
          <input
            className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            value={settings.endpoint}
            onChange={(event) => onChange({ endpoint: event.target.value })}
            placeholder={providerConfig?.defaultEndpoint}
          />
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Override the API endpoint if you host the bridge on another port.
          </p>
        </label>

        <label className="grid gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
          Model ID
          <input
            className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-800 shadow-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            value={settings.model}
            onChange={(event) => onChange({ model: event.target.value })}
          />
        </label>
      </div>

      <section className="grid gap-4">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-zinc-500">
          Generation Controls
        </h3>
        <div className="grid gap-3">
          <SliderInput
            label="Temperature"
            value={settings.temperature}
            min={0}
            max={2}
            step={0.05}
            onChange={(value) => onChange({ temperature: value })}
          />
          <SliderInput
            label="Top P"
            value={settings.topP}
            min={0}
            max={1}
            step={0.05}
            onChange={(value) => onChange({ topP: value })}
          />
          <SliderInput
            label="Presence Penalty"
            value={settings.presencePenalty}
            min={-2}
            max={2}
            step={0.1}
            onChange={(value) => onChange({ presencePenalty: value })}
          />
          <SliderInput
            label="Frequency Penalty"
            value={settings.frequencyPenalty}
            min={-2}
            max={2}
            step={0.1}
            onChange={(value) => onChange({ frequencyPenalty: value })}
          />
          <SliderInput
            label="Max Tokens"
            value={settings.maxTokens}
            min={256}
            max={8192}
            step={64}
            onChange={(value) => onChange({ maxTokens: Math.round(value) })}
          />
        </div>
      </section>

      <section className="grid gap-3">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-zinc-500">
          Automation
        </h3>
        <ToggleRow
          label="Stream Responses"
          description="Receive token-by-token updates for low-latency interactions."
          checked={settings.stream}
          onChange={(checked) => onChange({ stream: checked })}
        />
        <ToggleRow
          label="Auto Speak Assistant"
          description="Play responses through your speakers once generation completes."
          checked={settings.autoSpeak}
          onChange={(checked) => onChange({ autoSpeak: checked })}
        />
        <ToggleRow
          label="Allow Local Commands"
          description="Permit the assistant to execute shell commands on this machine. Use responsibly."
          checked={settings.enableSystemCommands}
          onChange={(checked) => onChange({ enableSystemCommands: checked })}
          tone="danger"
        />
      </section>
    </aside>
  );
}

type SliderInputProps = {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
};

function SliderInput({ label, min, max, step, value, onChange }: SliderInputProps) {
  return (
    <label className="flex flex-col gap-2 text-sm font-medium text-zinc-700 dark:text-zinc-200">
      <div className="flex items-center justify-between">
        <span>{label}</span>
        <span className="rounded bg-zinc-200/60 px-2 py-0.5 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
          {value}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(parseFloat(event.target.value))}
        className="h-1 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 dark:bg-zinc-800"
      />
    </label>
  );
}

type ToggleRowProps = {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  tone?: 'default' | 'danger';
};

function ToggleRow({ label, description, checked, onChange, tone = 'default' }: ToggleRowProps) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-3 rounded-2xl border px-4 py-3 transition-colors',
        {
          'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900': tone === 'default',
          'border-red-400 bg-red-500/5 text-red-600 dark:border-red-600 dark:bg-red-500/10 dark:text-red-400':
            tone === 'danger',
        },
      )}
    >
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 rounded border-zinc-300 text-primary focus:ring-2 focus:ring-primary/30"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="space-y-1 text-sm">
        <span className="font-semibold">{label}</span>
        <p className="text-xs opacity-70">{description}</p>
      </span>
    </label>
  );
}
