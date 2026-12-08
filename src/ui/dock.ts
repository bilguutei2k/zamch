/**
 * The dock: a strip fixed to the bottom of the screen for news that arrives
 * on its own (the connection dropped, a new version is ready). Writing such a
 * message into the page would push everything below it down; the dock covers
 * the bottom edge instead, and the page gets the same space added at its end
 * so nothing stays hidden under it.
 *
 * Any screen can put one message per key; <App> renders them.
 */

import { useEffect, useState } from 'preact/hooks';

export interface DockMessage {
  text: string;
  tone?: 'quiet' | 'error';
  action?: { label: string; onClick: () => void };
}

const messages = new Map<string, DockMessage>();
const listeners = new Set<() => void>();

function changed(): void {
  listeners.forEach((l) => l());
}

export function setDockMessage(key: string, message: DockMessage | null): void {
  if (message) messages.set(key, message);
  else if (messages.has(key)) messages.delete(key);
  else return;
  changed();
}

/** Show `message` under `key` while the calling component is mounted and the message is not null. */
export function useDockMessage(key: string, message: DockMessage | null): void {
  const text = message?.text ?? null;
  const label = message?.action?.label ?? null;
  useEffect(() => {
    setDockMessage(key, message);
    // The action closes over fresh state on each render; the key and text decide when to update.
  }, [key, text, label]);
  useEffect(() => () => setDockMessage(key, null), [key]);
}

/** The current messages, in the order their keys were first set. */
export function useDock(): DockMessage[] {
  const [list, setList] = useState<DockMessage[]>(() => [...messages.values()]);
  useEffect(() => {
    const update = () => setList([...messages.values()]);
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  return list;
}
