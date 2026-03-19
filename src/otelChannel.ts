import type { TracingChannel } from 'node:diagnostics_channel';
import type { Span } from '@opentelemetry/api';
import { STARTED } from './symbols';

/**
 * Simplified subscribe handlers — 2 hooks instead of 5.
 */
export interface OtelChannelHandlers<TData> {
  start?: (data: TData & { span?: Span }) => void;
  end?: (
    data: TData & { span?: Span; error?: unknown; result?: unknown },
  ) => void;
}

type NativeSubscribers = {
  start: (data: any) => void;
  asyncStart: (data: any) => void;
  end: (data: any) => void;
  asyncEnd: (data: any) => void;
  error: (data: any) => void;
};

/**
 * Wraps a native TracingChannel with a simplified 2-hook subscribe API.
 *
 * Hook mapping:
 * - User `start` → native `start` (with dedup flag) + native `asyncStart` (if start never fired)
 * - User `end`   → native `asyncEnd` (data.error is set if errored)
 * - Native `end` and `error` are no-ops (use `.native` escape hatch if needed)
 */
export class OtelChannel<TData extends object = any> {
  private _channel: TracingChannel<TData & { span?: Span }>;
  private _handlersMap = new WeakMap<
    OtelChannelHandlers<TData>,
    NativeSubscribers
  >();

  constructor(channel: TracingChannel<TData & { span?: Span }>) {
    this._channel = channel;
  }

  /**
   * Subscribe with simplified hooks.
   *
   * - `start(data)` fires once at trace start (deduped across start/asyncStart)
   * - `end(data)` fires when the async trace completes; check `data.error` for errors
   */
  subscribe(handlers: OtelChannelHandlers<TData>): void {
    const nativeHandlers: NativeSubscribers = {
      start: (data) => {
        (data as any)[STARTED] = true;
        handlers.start?.(data);
      },
      asyncStart: (data) => {
        if (!(data as any)[STARTED]) {
          handlers.start?.(data);
        }
      },
      end: () => {},
      asyncEnd: (data) => {
        handlers.end?.(data);
      },
      error: () => {},
    };

    this._handlersMap.set(handlers, nativeHandlers);
    this._channel.subscribe(nativeHandlers);
  }

  /**
   * Unsubscribe previously registered handlers.
   */
  unsubscribe(handlers: OtelChannelHandlers<TData>): void {
    const nativeHandlers = this._handlersMap.get(handlers);
    if (nativeHandlers) {
      this._channel.unsubscribe(nativeHandlers);
      this._handlersMap.delete(handlers);
    }
  }

  /**
   * Escape hatch: access the raw native TracingChannel for advanced use cases
   * (e.g., subscribing to native `end` for pure traceSync usage).
   */
  get native(): TracingChannel<TData & { span?: Span }> {
    return this._channel;
  }
}
