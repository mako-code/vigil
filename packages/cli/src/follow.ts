import type WebSocket from 'ws';
import type { VigilEvent } from '@vigil/client';
import { newLogText, type Run, type RunLogEvent } from '@vigil/shared';

interface Output {
  stage(name: string, command: string): void;
  write(text: string): void;
}

/** Keep positions, not another copy of a potentially large build log. */
function transcript(output: Output) {
  const stages: { out: number; err: number }[] = [];
  let newline = true;
  const endLine = () => {
    if (!newline) output.write('\n');
    newline = true;
  };
  const at = (index: number, name: string, command = '') => {
    if (index === stages.length) {
      endLine();
      output.stage(name, command);
      stages.push({ out: 0, err: 0 });
    }
    return stages[index];
  };
  const append = (stage: (typeof stages)[number], stream: 'out' | 'err', text: string, offset?: number) => {
    const more = newLogText(stage[stream], text, offset);
    if (!more) return;
    stage[stream] += more.length;
    output.write(more);
    newline = more.endsWith('\n');
  };
  return {
    endLine,
    snapshot(run: Run) {
      for (const [index, log] of run.logs.entries()) {
        const stage = at(index, log.stage, log.command);
        for (const [stream, text] of [
          ['out', log.stdout],
          ['err', log.stderr],
        ] as const) {
          const from = log.cut?.[stream] ?? 0;
          // Core kept only the end, and what is missing was never seen here: go on from what there is
          if (from > stage[stream]) stage[stream] = from;
          append(stage, stream, text, from);
        }
      }
    },
    event(event: RunLogEvent) {
      const index = event.log_index;
      const stage = at(index, event.stage, event.command);
      if (!stage) return;
      if (event.stream === 'out' || event.stream === 'err') append(stage, event.stream, event.text ?? '', event.offset);
      if (event.stream === 'end' && index === stages.length - 1) endLine();
    },
  };
}

interface FollowOptions extends Output {
  socket?: WebSocket;
  deadline?: number;
  read(signal: AbortSignal): Promise<Run>;
}
type Result = { u: Run; timedOut: false } | { u?: undefined; timedOut: true };

/** Lines come over the socket as they are printed, the run whole once it ended. On socket loss, keep following via HTTP. */
export function followRun(id: string, options: FollowOptions): Promise<Result> {
  const { socket, deadline } = options;
  const output = transcript(options);
  const controller = new AbortController();
  const { signal } = controller;

  return new Promise((resolve, reject) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    let reading = false;
    let again = false;
    const stop = () => {
      controller.abort();
      clearTimeout(poll);
      clearTimeout(timeout);
      socket?.removeAllListeners();
      socket?.on('error', () => {});
      socket?.terminate();
      output.endLine();
    };
    const receive = (u: Run) => {
      if (signal.aborted) return;
      output.snapshot(u);
      if (u.status === 'Complete') {
        stop();
        resolve({ u, timedOut: false });
      }
    };
    const check = async () => {
      if (signal.aborted) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      try {
        receive(await options.read(signal));
      } catch (error) {
        if (signal.aborted) return;
        stop();
        reject(error);
        return;
      } finally {
        reading = false;
      }
      if (signal.aborted) return;
      if (again) {
        again = false;
        void check();
      } else if (polling) poll = setTimeout(check, 2000);
    };
    const fallback = () => {
      if (polling || signal.aborted) return;
      polling = true;
      void check();
    };
    if (deadline !== undefined) {
      timeout = setTimeout(
        () => {
          stop();
          resolve({ timedOut: true });
        },
        Math.max(0, deadline - Date.now()),
      );
    }
    if (!socket) return fallback();
    socket.once('open', () => {
      socket.send(JSON.stringify({ t: 'runs', output: false }));
      void check();
    });
    socket.on('error', fallback);
    socket.once('close', fallback);
    socket.on('message', (raw) => {
      let message: { t: string; e?: VigilEvent };
      try {
        message = JSON.parse(String(raw));
      } catch {
        return fallback();
      }
      if (message.t !== 'event') return;
      const event = message.e;
      if (event?.type === 'update_log' && event.id === id) output.event(event);
      if (event?.type !== 'run' || event.run.id !== id) return;
      // Vigil 1.1.4 and older send the run whole, and a step that did not stream in no other way
      if (Array.isArray(event.run.logs)) receive(event.run);
      // the event says that it ended; the run whole is read
      else if (event.run.status === 'Complete') void check();
    });
  });
}
