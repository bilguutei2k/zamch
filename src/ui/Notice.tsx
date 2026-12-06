import type { ComponentChildren } from 'preact';

interface Props {
  tone?: 'info' | 'error' | 'quiet';
  children: ComponentChildren;
  action?: { label: string; onClick: () => void };
}

/** A written state: a sentence or two with an optional action, marked by a hairline. */
export function Notice({ tone = 'info', children, action }: Props) {
  const cls = tone === 'error' ? 'notice notice--error' : tone === 'quiet' ? 'notice notice--quiet' : 'notice';
  return (
    <div class={cls}>
      {children}
      {action && (
        <div class="notice__actions">
          <button type="button" class="btn btn--line btn--small" onClick={action.onClick}>
            {action.label}
          </button>
        </div>
      )}
    </div>
  );
}
