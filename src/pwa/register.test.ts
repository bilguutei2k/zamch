import { describe, expect, it, vi } from 'vitest';
import { createUsedFiles, setupServiceWorker, type UsedFiles } from './register';

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing';
  posted: unknown[] = [];
  postMessage(message: unknown) {
    this.posted.push(message);
  }
  become(state: ServiceWorkerState) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  update = vi.fn(async () => undefined);
  startInstall(): FakeWorker {
    const w = new FakeWorker();
    this.installing = w;
    this.dispatchEvent(new Event('updatefound'));
    return w;
  }
}

class FakeContainer extends EventTarget {
  controller: FakeWorker | null = null;
  registration = new FakeRegistration();
  register = vi.fn(async (_url: string, _opts: RegistrationOptions) => this.registration);
  changeController(w: FakeWorker) {
    this.controller = w;
    this.dispatchEvent(new Event('controllerchange'));
  }
}

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';
  baseURI = 'https://user.github.io/zamch/index.html?x=1#/tuhai';
}

function setup(opts: { controlled?: boolean; lowData?: boolean; used?: UsedFiles } = {}) {
  const container = new FakeContainer();
  if (opts.controlled) container.controller = new FakeWorker();
  const document = new FakeDocument();
  const reload = vi.fn();
  let clock = 0;
  const updates: (() => void)[] = [];
  const start = () =>
    setupServiceWorker(
      {
        container: container as unknown as ServiceWorkerContainer,
        document: document as unknown as Document,
        reload,
        now: () => clock,
        lowData: () => opts.lowData ?? false,
        used: opts.used,
      },
      (apply) => updates.push(apply),
    );
  return { container, document, reload, updates, start, tick: (ms: number) => (clock += ms) };
}

describe('setupServiceWorker', () => {
  it('registers sw.js next to the document with scope ./', async () => {
    const t = setup();
    await t.start();
    expect(t.container.register).toHaveBeenCalledWith('https://user.github.io/zamch/sw.js', { scope: './' });
  });

  it('does not offer an update or reload on the first install', async () => {
    const t = setup();
    await t.start();
    const w = t.container.registration.startInstall();
    w.become('installed');
    t.container.changeController(w); // clients.claim()
    expect(t.updates).toHaveLength(0);
    expect(t.reload).not.toHaveBeenCalled();
  });

  it('asks the worker to keep what the page already loaded: on first takeover and when hidden', async () => {
    const t = setup();
    await t.start();
    const w = t.container.registration.startInstall();
    w.become('installed');
    t.container.changeController(w);
    expect(w.posted).toEqual(['KEEP_USED']);
    t.document.visibilityState = 'hidden';
    t.document.dispatchEvent(new Event('visibilitychange'));
    expect(w.posted).toEqual(['KEEP_USED', 'KEEP_USED']);
    expect(t.container.registration.update).not.toHaveBeenCalled();
  });

  it('names the files the page has used, when they are used and with every later message', async () => {
    const used = createUsedFiles();
    const t = setup({ used });
    await t.start();
    used.add('https://user.github.io/zamch/data/graph2.bin.gz');
    const w = t.container.registration.startInstall();
    w.become('installed');
    t.container.changeController(w);
    const message = { type: 'KEEP_USED', used: ['https://user.github.io/zamch/data/graph2.bin.gz'] };
    expect(w.posted).toEqual([message]);
    used.add('https://user.github.io/zamch/data/graph2.bin.gz');
    expect(w.posted).toHaveLength(1);
    used.add('https://user.github.io/zamch/assets/engine-1.js');
    expect(w.posted).toHaveLength(2);
    expect(w.posted[1]).toEqual({ type: 'KEEP_USED', used: [...message.used, 'https://user.github.io/zamch/assets/engine-1.js'] });
  });

  it('offers a waiting update once, activates it on apply, then reloads once', async () => {
    const t = setup({ controlled: true });
    await t.start();
    const w = t.container.registration.startInstall();
    t.container.registration.dispatchEvent(new Event('updatefound'));
    w.become('installed');
    expect(t.updates).toHaveLength(1);
    t.updates[0]();
    expect(w.posted).toEqual(['SKIP_WAITING']);
    t.container.changeController(w);
    t.container.changeController(w);
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it('offers a worker that was already waiting from an earlier visit', async () => {
    const t = setup({ controlled: true });
    t.container.registration.waiting = new FakeWorker();
    await t.start();
    expect(t.updates).toHaveLength(1);
  });

  it('checks for a new version when the page comes back, at most hourly', async () => {
    const t = setup({ controlled: true });
    await t.start();
    const show = () => t.document.dispatchEvent(new Event('visibilitychange'));
    t.tick(10 * 60 * 1000);
    show();
    expect(t.container.registration.update).not.toHaveBeenCalled();
    t.tick(60 * 60 * 1000);
    show();
    show();
    expect(t.container.registration.update).toHaveBeenCalledTimes(1);
  });

  it('makes no extra update checks with data saver on', async () => {
    const t = setup({ controlled: true, lowData: true });
    await t.start();
    t.tick(2 * 60 * 60 * 1000);
    t.document.dispatchEvent(new Event('visibilitychange'));
    expect(t.container.registration.update).not.toHaveBeenCalled();
  });
});
