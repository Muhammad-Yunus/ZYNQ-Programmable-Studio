import { EventEmitter } from 'events';

export interface BuildLogEvent {
  buildId: number;
  line?: string;
  status?: 'running' | 'success' | 'failed';
  artifactPath?: string | null;
  durationMs?: number | null;
  done?: boolean;
}

class BuildStreamBus extends EventEmitter {
  emitLine(buildId: number, line: string) {
    this.emit(`build:${buildId}`, { buildId, line } satisfies BuildLogEvent);
  }

  emitComplete(
    buildId: number,
    status: 'success' | 'failed',
    artifactPath: string | null,
    durationMs: number
  ) {
    this.emit(`build:${buildId}`, {
      buildId,
      status,
      artifactPath,
      durationMs,
      done: true,
    } satisfies BuildLogEvent);
  }
}

export const buildBus = new BuildStreamBus();
