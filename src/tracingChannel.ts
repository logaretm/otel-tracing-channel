import { tracingChannel as nativeTracingChannel } from 'node:diagnostics_channel';
import type { TracingChannel } from 'node:diagnostics_channel';
import { context, trace, type Span } from '@opentelemetry/api';
import { debugLog, isSpan } from './utils';
import { OtelChannel } from './otelChannel';

/**
 * Transform function that creates a span from the channel data
 */
export type OtelTracingChannelTransform<TData = any> = (data: TData) => Span;

type WithSpan<TData = any> = TData & { span?: Span };

/**
 * Creates a new tracing channel with proper context propagation and a simplified subscribe API.
 *
 * @param channelNameOrInstance - Either a channel name string or an existing TracingChannel instance.
 * @param transformStart - Function that creates an OpenTelemetry span from the channel data.
 * @returns An OtelChannel wrapper with simplified 2-hook subscribe API
 *
 * @example
 * ```ts
 * import { tracingChannel } from 'otel-tracing-channel';
 * import { trace } from '@opentelemetry/api';
 *
 * const channel = tracingChannel('my-operation', (data) => {
 *   return trace.getTracer('my-app').startSpan('my-operation');
 * });
 *
 * // Simplified: 2 hooks instead of 5
 * channel.subscribe({
 *   start(data) { /* runs once at trace start *​/ },
 *   end(data) {
 *     if (data.error) data.span?.recordException(data.error);
 *     data.span?.end();
 *   }
 * });
 *
 * // For advanced/sync use cases, access the raw channel:
 * channel.native.subscribe({ end(data) { /* native sync end hook *​/ } });
 * ```
 */
export function tracingChannel<TData extends object = any>(
  channelNameOrInstance: string | TracingChannel<TData, TData>,
  transformStart: OtelTracingChannelTransform<TData>,
): OtelChannel<TData> {
  // Get or create the channel
  const channel =
    typeof channelNameOrInstance === 'string'
      ? nativeTracingChannel<WithSpan<TData>, WithSpan<TData>>(
          channelNameOrInstance,
        )
      : channelNameOrInstance;

  try {
    // Get OTel's internal AsyncLocalStorage
    const contextManager = (context as any)._getContextManager();

    if (!contextManager?._asyncLocalStorage) {
      debugLog('Could not access OpenTelemetry AsyncLocalStorage');
      debugLog('Context propagation will NOT work!');
      return new OtelChannel(channel);
    }

    const otelStorage = contextManager._asyncLocalStorage;
    debugLog('Found OpenTelemetry AsyncLocalStorage');

    // Bind the start channel with the transform
    // @ts-ignore - bindStore types don't account for AsyncLocalStorage of different type
    channel.start.bindStore(otelStorage, (data: WithSpan<TData>) => {
      debugLog('Creating span in bindStore transform');

      // Call the user's transform to create the span
      const span = transformStart(data);
      if (!isSpan(span)) {
        debugLog(
          `"transformStart" returned a non-span value, this may break child span relationship`,
        );
        // Return the current context without modification
        return context.active();
      }

      // Store the span on data so event handlers can access it
      data.span = span;

      // Wrap the span in a context and return it
      // This is what gets stored in AsyncLocalStorage
      const ctx = trace.setSpan(context.active(), span);

      debugLog('Returning context to AsyncLocalStorage');
      return ctx;
    });

    debugLog('OTel context bound to tracing channel');
  } catch (err) {
    debugLog('Error setting up OTel context binding:', err);
  }

  return new OtelChannel(channel);
}
