/**
 * Lets at most `concurrency` tasks run at once; others wait in a queue of at most `maxQueue`.
 * A task that waits longer than `maxWaitMs`, or finds the queue full, is refused with `onBusy()`.
 * Used to cap memory-heavy password hashing on small servers.
 */
export function createConcurrencyLimiter({ concurrency, maxQueue, maxWaitMs, onBusy }) {
  let running = 0;
  const queue = [];

  function next() {
    while (running < concurrency && queue.length) {
      const job = queue.shift();
      clearTimeout(job.timer);
      start(job);
    }
  }

  function start(job) {
    running += 1;
    Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { running -= 1; next(); });
  }

  return {
    run(fn) {
      return new Promise((resolve, reject) => {
        const job = { fn, resolve, reject };
        if (running < concurrency) return start(job);
        if (queue.length >= maxQueue) return reject(onBusy());
        job.timer = setTimeout(() => {
          const i = queue.indexOf(job);
          if (i >= 0) { queue.splice(i, 1); reject(onBusy()); }
        }, maxWaitMs);
        job.timer.unref?.();
        queue.push(job);
      });
    },
    get running() { return running; },
    get waiting() { return queue.length; },
  };
}
