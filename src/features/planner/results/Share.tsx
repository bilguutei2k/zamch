/**
 * «Хуваалцах»: copy the plan's link (Clipboard API, then execCommand, then a
 * selectable field), and the system share sheet where there is one, with a
 * plain-text summary.
 */

import { useRef, useState } from 'preact/hooks';
import { announce } from '../../../app/announce';

interface Props {
  url: string;
  title: string;
  text: string;
}

type CopyState = 'idle' | 'copied' | 'manual';

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the older way */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function Share({ url, title, text }: Props) {
  const [copy, setCopy] = useState<CopyState>('idle');
  const field = useRef<HTMLInputElement>(null);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const onCopy = async () => {
    const ok = await copyText(url);
    if (ok) {
      setCopy('copied');
      announce('Холбоос хуулагдлаа.');
    } else {
      setCopy('manual');
      announce('Холбоосыг хуулж чадсангүй. Доорх талбараас сонгоод хуулна уу.');
      requestAnimationFrame(() => field.current?.select());
    }
  };

  const onShare = async () => {
    try {
      await navigator.share({ title, text, url });
    } catch (err) {
      // Closing the share sheet is not an error worth reporting.
      if ((err as { name?: string })?.name !== 'AbortError') void onCopy();
    }
  };

  return (
    <section class="sec share" aria-labelledby="share-h">
      <h2 id="share-h">Хуваалцах</h2>
      <p class="meta share__lead">
        Холбоосоор орсон хүн ижил замыг харна. Цаг агаарыг тухайн үед гарсан хамгийн сүүлийн урьдчилсан мэдээгээр
        дахин тооцоолно.
      </p>
      <div class="share__actions">
        {canShare && (
          <button type="button" class="btn" onClick={onShare}>
            Хуваалцах
          </button>
        )}
        <button type="button" class={canShare ? 'btn btn--line' : 'btn'} onClick={onCopy}>
          Холбоос хуулах
        </button>
      </div>
      <p class="share__status meta" aria-hidden="true">
        {copy === 'copied' ? 'Холбоос хуулагдлаа.' : ' '}
      </p>
      {copy === 'manual' && (
        <div class="field">
          <label class="label" for="share-url">
            Холбоос
          </label>
          <input
            ref={field}
            id="share-url"
            class="input"
            type="text"
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
          />
          <p class="field__note is-error">Холбоосыг хуулж чадсангүй. Талбараас сонгоод хуулна уу.</p>
        </div>
      )}
    </section>
  );
}
