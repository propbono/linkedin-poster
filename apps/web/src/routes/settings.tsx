import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AIProvider, UserSettings } from '@linkedin-poster/render';
import {
  useAuthStatus,
  useSettings,
  saveSettings,
  disconnectLinkedIn,
  formatDate,
  oauthStartUrl,
} from '../api';

export function Settings() {
  const queryClient = useQueryClient();
  const auth = useAuthStatus();
  const settings = useSettings();

  const [slots, setSlots] = useState<string[]>(['09:00']);
  const [provider, setProvider] = useState<AIProvider>('deepseek');
  const [model, setModel] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Initialize the local form once settings load.
  useEffect(() => {
    if (settings.data) {
      setSlots(settings.data.preferred_time_slots.length ? settings.data.preferred_time_slots : ['09:00']);
      setProvider(settings.data.ai_provider);
      setModel(settings.data.ai_model ?? '');
    }
  }, [settings.data]);

  const saveMutation = useMutation({
    mutationFn: (data: Partial<UserSettings>) => saveSettings(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setNotice('Saved.');
      setError(null);
    },
    onError: (err) => {
      setError((err as Error).message);
      setNotice(null);
    },
  });

  const disconnectMutation = useMutation({
    mutationFn: disconnectLinkedIn,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['auth'] });
      setNotice('Disconnected LinkedIn.');
    },
  });

  function save() {
    setNotice(null);
    const cleanSlots = slots.filter((s) => /^\d{2}:\d{2}$/.test(s));
    if (cleanSlots.length === 0) {
      setError('Add at least one valid time slot (HH:mm).');
      return;
    }
    saveMutation.mutate({
      preferred_time_slots: cleanSlots,
      ai_provider: provider,
      ai_model: model.trim(),
    });
  }

  return (
    <div>
      <h1>Settings</h1>

      <div className="card">
        <h2>LinkedIn connection</h2>
        {auth.data?.connected ? (
          <>
            <p>
              Connected as <strong>{auth.data.name ?? auth.data.person_urn}</strong>.
            </p>
            <p className="hint">
              Access token expires {formatDate(auth.data.token_expires_at)}
              {auth.data.days_until_expiry != null
                ? ` (${auth.data.days_until_expiry} day(s) left)`
                : ''}
              . LinkedIn tokens last 60 days and do not silently refresh for self-serve apps —
              reconnect when prompted.
            </p>
            <button
              className="danger"
              onClick={() => disconnectMutation.mutate()}
              disabled={disconnectMutation.isPending}
            >
              Disconnect LinkedIn
            </button>
          </>
        ) : (
          <p>
            LinkedIn is not connected.{' '}
            <a href={oauthStartUrl()} className="hint">
              Connect LinkedIn
            </a>
          </p>
        )}
      </div>

      <div className="card">
        <h2>Preferred time slots</h2>
        <p className="hint">
          Default posting times shown as one-click options in the composer. Times are in your
          local timezone.
        </p>
        {slots.map((slot, i) => (
          <div className="ai-row" key={i}>
            <input
              type="text"
              value={slot}
              placeholder="HH:mm"
              onChange={(e) =>
                setSlots((prev) => prev.map((s, si) => (si === i ? e.target.value : s)))
              }
            />
            <button
              type="button"
              onClick={() => setSlots((prev) => prev.filter((_, si) => si !== i))}
            >
              Remove
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setSlots((prev) => [...prev, '12:30'])}>
          Add slot
        </button>
      </div>

      <div className="card">
        <h2>AI provider</h2>
        <div className="field">
          <label>Default provider</label>
          <select value={provider} onChange={(e) => setProvider(e.target.value as AIProvider)}>
            <option value="deepseek">DeepSeek (cloud, default)</option>
            <option value="ollama">Ollama (local, $0)</option>
          </select>
        </div>
        <div className="field">
          <label>Model override (optional)</label>
          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={
              provider === 'deepseek' ? 'deepseek-chat' : 'llama3.2:3b'
            }
          />
        </div>
        <p className="hint">
          DeepSeek uses the <code>DEEPSEEK_API_KEY</code> Worker secret. Ollama must be running on
          the machine that runs the worker (e.g. <code>localhost:11434</code> during local dev).
        </p>
      </div>

      {notice && <p className="hint">{notice}</p>}
      {error && <p className="error-text">{error}</p>}
      <button className="primary" onClick={save} disabled={saveMutation.isPending}>
        {saveMutation.isPending ? 'Saving…' : 'Save settings'}
      </button>
    </div>
  );
}
