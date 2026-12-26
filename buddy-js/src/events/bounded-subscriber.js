// Optional bounded delivery adapter. This is not a durable event store.
// One callback may be in flight in addition to maxQueued waiting events.
export function createBoundedSubscriber({ onEvent, maxQueued = 128 } = {}) {
  if (typeof onEvent !== 'function') throw new TypeError('event handler required');
  if (!Number.isInteger(maxQueued) || maxQueued < 1 || maxQueued > 10000) throw new RangeError('maxQueued must be an integer from 1 to 10000');
  const queue = [];
  let running = false, closed = false, terminalSeen = false, dropped = 0, errors = 0, delivered = 0;
  const waiters = [];
  function settle() {
    if (!running && queue.length === 0) while (waiters.length) waiters.shift()();
  }
  function pump() {
    if (running || !queue.length) { settle(); return; }
    running = true;
    const event = queue.shift();
    Promise.resolve().then(() => onEvent(event)).then(() => { delivered++; }, () => { errors++; }).finally(() => {
      running = false;
      pump();
    });
  }
  const isTerminal = (event) => event?.type === 'run.completed' || event?.type === 'run.failed' || event?.type === 'run.cancelled';
  return {
    push(event) {
      if (closed || terminalSeen) return false;
      const terminal = isTerminal(event);
      if (queue.length >= maxQueued) {
        dropped++;
        if (!terminal) return false;
        // Retain the terminal event by evicting the oldest waiting item. The
        // in-flight callback is never interrupted or reordered.
        queue.shift();
      }
      if (terminal) terminalSeen = true;
      queue.push(event);
      pump();
      return true;
    },
    stats() { return { queued: queue.length, inFlight: running ? 1 : 0, delivered, dropped, errors, closed, terminalSeen }; },
    close() {
      closed = true;
      if (!running && !queue.length) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}
