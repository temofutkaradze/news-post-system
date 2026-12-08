// SPDX-License-Identifier: AGPL-3.0-or-later
/** One worker / model at a time; cancellation terminates inference and releases its session. */
const THREAD_START_LIMIT = 45000;
export class Segmenter {
  cancel() { if (this.active) this.active.cancel(); }
  run(blob, quality, progress) {
    this.cancel();
    if (!globalThis.Worker || !globalThis.WebAssembly) return Promise.reject(Error('Automatic masking is unsupported here. Import a mask or use the correction brush.'));
    return new Promise((resolve, reject) => {
      let worker, watchdog, finished = false, threads = 1;
      const started = performance.now();
      this.details = ''; // how long the model took to get ready, and on how many threads
      const active = { cancel: () => finish(new DOMException('Processing cancelled', 'AbortError')) };
      const finish = (error, result) => {
        if (finished) return; finished = true; clearTimeout(timeout); clearTimeout(watchdog); worker.terminate();
        if (this.active === active) this.active = null;
        error ? reject(error) : resolve(result);
      };
      const timeout = setTimeout(() => finish(Error('Masking timed out. Your photographs and previous mask are safe. Try Compact mode, import a mask, or paint it manually.')), 180000);
      // If several threads fail on this device, use one thread now and for the rest of the visit.
      const fail = error => {
        if (threads > 1) { threads = 1; this.single = true; clearTimeout(watchdog); worker.terminate(); start(); }
        else finish(error);
      };
      const start = () => {
        const current = worker = new Worker(new URL('./segment-worker.js?v=keep-1', import.meta.url), { type: 'module' });
        current.onmessage = ({data}) => {
          if (current !== worker) return;
          if (data.kind === 'progress') progress(data);
          else if (data.kind === 'starting') { threads = data.threads; if (threads > 1) watchdog = setTimeout(() => fail(), THREAD_START_LIMIT); }
          else if (data.kind === 'ready') {
            clearTimeout(watchdog);
            const seconds = ((performance.now() - started) / 1000).toFixed(1);
            const count = `${data.threads} thread${data.threads > 1 ? 's' : ''}`;
            const reason = data.threads > 1 ? '' : this.single ? ', several failed' : globalThis.crossOriginIsolated ? '' : ', not enabled';
            this.details = ` (model ${seconds}s${data.saved ? ', saved' : ', downloaded'} · ${count}${reason})`;
          }
          else if (data.kind === 'result') finish(null, data.blob);
          else if (data.kind === 'error') fail(Error('Automatic masking failed: '+data.message+' Use an imported mask or manual correction.'));
        };
        current.onerror = event => { event.preventDefault(); if (current === worker) fail(Error('The masking worker could not load. Check your connection or use an imported mask / manual correction.')); };
        current.postMessage({ blob, quality, single: !!this.single });
      };
      this.active = active;
      start();
    });
  }
}
