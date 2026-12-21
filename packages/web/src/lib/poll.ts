/** Keep the start-to-start interval when a read is quick. A slow read can miss any number of ticks,
 * but only one refresh is due when it finishes. Nothing is scheduled in a hidden tab. */
export function pollVisible(
  every: number,
  read: () => Promise<void>,
  page: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'> = document,
) {
  let stopped = false;
  let reading = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async () => {
    if (stopped || reading || page.hidden) return;
    reading = true;
    const start = Date.now();
    try {
      await read();
    } finally {
      reading = false;
      const elapsed = Math.max(0, Date.now() - start);
      if (!stopped && !page.hidden) timer = setTimeout(poll, Math.max(0, every - elapsed));
    }
  };
  const visibility = () => {
    clearTimeout(timer);
    if (!page.hidden) void poll();
  };
  page.addEventListener('visibilitychange', visibility);
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    page.removeEventListener('visibilitychange', visibility);
  };
}
