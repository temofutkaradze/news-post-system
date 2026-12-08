// SPDX-License-Identifier: AGPL-3.0-or-later
/** One worker / model at a time; cancellation terminates inference and releases its session. */
const THREAD_START_LIMIT = 45000;
// Remembers on this device whether keeping the model caused trouble. 'trying' left behind
// means the page died while using it, so it is switched off.
const STORAGE = 'mask-model-storage';
const storage = {
  get() { try { return localStorage.getItem(STORAGE); } catch { return 'off'; } },
  set(value) { try { value ? localStorage.setItem(STORAGE, value) : localStorage.removeItem(STORAGE); } catch { /* private mode */ } }
};
export class Segmenter {
  constructor() { globalThis.addEventListener?.('pagehide', () => this.cancel()); }
  cancel() { if (this.active) this.active.cancel(); this.release?.(); }
  run(blob, quality, progress) {
    this.cancel();
    if (!globalThis.Worker || !globalThis.WebAssembly) return Promise.reject(Error('Automatic masking is unsupported here. Import a mask or use the correction brush.'));
    return new Promise((resolve, reject) => {
      let worker, watchdog, finished = false, threads = 1, storageFailed = false;
      if (storage.get() === 'trying') storage.set('off');
      let store = storage.get() !== 'off';
      if (store) storage.set('trying');
      this.details = ''; // where the preparation time went, and on how many threads
      const active = { cancel: () => finish(new DOMException('Processing cancelled', 'AbortError')) };
      const finish = (error, result) => {
        if (finished) return; finished = true; clearTimeout(timeout); clearTimeout(watchdog);
        const current = worker;
        const release = () => {
          clearTimeout(linger); current.terminate();
          if (this.release === release) this.release = null;
          if (!error && storageFailed) storage.set('off'); // it worked only without storage
          else if (storage.get() === 'trying') storage.set(null);
        };
        let linger;
        if (!error && store) { // let the worker finish saving the model
          this.release = release; linger = setTimeout(release, 20000);
          current.onmessage = ({data}) => { if (data.kind === 'done') release(); };
          current.onerror = event => { event.preventDefault(); release(); };
        } else release();
        if (this.active === active) this.active = null;
        error ? reject(error) : resolve(result);
      };
      const timeout = setTimeout(() => finish(Error('Masking timed out. Your photographs and previous mask are safe. Try Compact mode, import a mask, or paint it manually.')), 180000);
      // First retry without stored model files. If several threads fail on this device,
      // use one thread now and for the rest of the visit.
      const fail = error => {
        if (store) { store = false; storageFailed = true; clearTimeout(watchdog); worker.terminate(); start(); }
        else if (threads > 1) { threads = 1; this.single = true; clearTimeout(watchdog); worker.terminate(); start(); }
        else finish(error);
      };
      const start = () => {
        const current = worker = new Worker(new URL('./segment-worker.js?v=keep-2', import.meta.url), { type: 'module' });
        current.onmessage = ({data}) => {
          if (current !== worker) return;
          if (data.kind === 'progress') progress(data);
          else if (data.kind === 'starting') { threads = data.threads; if (threads > 1) watchdog = setTimeout(() => fail(), THREAD_START_LIMIT); }
          else if (data.kind === 'ready') {
            clearTimeout(watchdog);
            const count = `${data.threads} thread${data.threads > 1 ? 's' : ''}`;
            const reason = data.threads > 1 ? '' : this.single ? ', several failed' : globalThis.crossOriginIsolated ? '' : ', not enabled';
            this.details = ` (${data.saved ? 'saved' : 'download'} ${data.download.toFixed(1)}s · start ${data.start.toFixed(1)}s · ${count}${reason})`;
          }
          else if (data.kind === 'result') finish(null, data.blob);
          else if (data.kind === 'error') fail(Error('Automatic masking failed: '+data.message+' Use an imported mask or manual correction.'));
        };
        current.onerror = event => { event.preventDefault(); if (current === worker) fail(Error('The masking worker could not load. Check your connection or use an imported mask / manual correction.' + (event.message ? ` (${event.message})` : ''))); };
        current.postMessage({ blob, quality, single: !!this.single, store });
      };
      this.active = active;
      start();
    });
  }
}
