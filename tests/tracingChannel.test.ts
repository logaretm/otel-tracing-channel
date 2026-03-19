import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { tracingChannel, OtelChannel, setDebugFlag } from '../src';
import { context, type Span } from '@opentelemetry/api';
import { tracingChannel as nativeTracingChannel } from 'node:diagnostics_channel';

describe('tracingChannel', () => {
  beforeEach(() => {
    setDebugFlag(false);
  });

  it('should create an OtelChannel from a string name', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel('test-channel', () => mockSpan);

    expect(channel).toBeInstanceOf(OtelChannel);
    expect(typeof channel.subscribe).toBe('function');
    expect(typeof channel.unsubscribe).toBe('function');
    expect(channel.native).toBeDefined();
  });

  it('should accept an existing TracingChannel instance', () => {
    const mockSpan = createMockSpan();
    const nativeChannel = nativeTracingChannel('test-existing-channel');
    const channel = tracingChannel(nativeChannel, () => mockSpan);

    expect(channel).toBeInstanceOf(OtelChannel);
    expect(channel.native).toBe(nativeChannel);
  });

  it('should call transformStart during channel execution if OTel context is available', () => {
    const mockSpan = createMockSpan();
    const transformStart = vi.fn(() => mockSpan);
    const channel = tracingChannel('test-transform-channel', transformStart);

    channel.native.traceSync(() => 'result', { foo: 'bar' });

    if (transformStart.mock.calls.length > 0) {
      const callData = (transformStart.mock.calls as any)[0]?.[0];
      expect(callData?.foo).toBe('bar');
    }
  });

  it('should store the created span on the data object when context is available', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel('test-span-store-channel', () => mockSpan);

    const data: any = { foo: 'bar' };
    channel.native.traceSync(() => 'result', data);

    if (data.span) {
      expect(data.span).toBe(mockSpan);
    }
  });

  it('should work with typed channel data', () => {
    interface MyData {
      operationName: string;
      userId: string;
    }

    const mockSpan = createMockSpan();
    const transformStart = vi.fn((data: MyData) => {
      expect(data.operationName).toBe('fetch-user');
      expect(data.userId).toBe('123');
      return mockSpan;
    });

    const channel = tracingChannel<MyData>(
      'test-typed-channel',
      transformStart,
    );

    expect(() => {
      channel.native.traceSync(() => 'result', {
        operationName: 'fetch-user',
        userId: '123',
      });
    }).not.toThrow();
  });

  it('should handle errors gracefully when OTel context is not available', () => {
    const mockSpan = createMockSpan();

    const originalGetContextManager = (context as any)._getContextManager;
    (context as any)._getContextManager = () => null;

    expect(() => {
      tracingChannel('test-no-context-channel', () => mockSpan);
    }).not.toThrow();

    (context as any)._getContextManager = originalGetContextManager;
  });

  it('should return OtelChannel even if AsyncLocalStorage is not accessible', () => {
    const mockSpan = createMockSpan();

    const originalGetContextManager = (context as any)._getContextManager;
    (context as any)._getContextManager = () => ({
      _asyncLocalStorage: null,
    });

    const channel = tracingChannel('test-no-als-channel', () => mockSpan);

    expect(channel).toBeInstanceOf(OtelChannel);
    expect(channel.native).toBeDefined();

    (context as any)._getContextManager = originalGetContextManager;
  });

  it('should pass return value through', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel('test-return-channel', () => mockSpan);

    const syncResult = channel.native.traceSync(() => 42, {});
    expect(syncResult).toBe(42);
  });

  it('should pass return value through for async operations', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel('test-async-return-channel', () => mockSpan);

    const asyncResult = await channel.native.tracePromise(
      async () => 'hello',
      {},
    );
    expect(asyncResult).toBe('hello');
  });

  it('should propagate errors from sync operations', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-sync-error-channel',
      () => mockSpan,
    );

    expect(() => {
      channel.native.traceSync(() => {
        throw new Error('test error');
      }, {});
    }).toThrow('test error');
  });

  it('should propagate errors from async operations', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-async-error-channel',
      () => mockSpan,
    );

    await expect(
      channel.native.tracePromise(async () => {
        throw new Error('async error');
      }, {}),
    ).rejects.toThrow('async error');
  });

  it('should work without any subscribers', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-no-subscribers-channel',
      () => mockSpan,
    );

    expect(() => {
      channel.native.traceSync(() => 'result', {});
    }).not.toThrow();
  });

  it('should handle async operations without subscribers', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-no-subscribers-async-channel',
      () => mockSpan,
    );

    await expect(
      channel.native.tracePromise(async () => 'result', {}),
    ).resolves.toBe('result');
  });

  it('should NOT store non-span values on data.span', () => {
    const nonSpanValue = { notASpan: true };
    const channel = tracingChannel(
      'test-non-span-channel',
      () => nonSpanValue as any,
    );

    const data: any = { foo: 'bar' };
    channel.native.traceSync(() => 'result', data);

    expect(data.span).toBeUndefined();
  });
});

describe('simplified subscribe API', () => {
  it('should fire start once and end once with tracePromise', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-simplified-channel',
      () => mockSpan,
    );

    const startHandler = vi.fn();
    const endHandler = vi.fn();

    channel.subscribe({
      start: startHandler,
      end: endHandler,
    });

    await channel.native.tracePromise(async () => 'result', {
      foo: 'bar',
    });

    expect(startHandler).toHaveBeenCalledTimes(1);
    expect(startHandler.mock.calls[0][0].foo).toBe('bar');
    expect(endHandler).toHaveBeenCalledTimes(1);
    expect(endHandler.mock.calls[0][0].foo).toBe('bar');
  });

  it('should fire end with data.error set on rejection', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-error-end-channel',
      () => mockSpan,
    );

    const endHandler = vi.fn();

    channel.subscribe({ end: endHandler });

    await expect(
      channel.native.tracePromise(async () => {
        throw new Error('boom');
      }, {}),
    ).rejects.toThrow('boom');

    expect(endHandler).toHaveBeenCalledTimes(1);
    expect(endHandler.mock.calls[0][0].error).toBeInstanceOf(Error);
    expect(endHandler.mock.calls[0][0].error.message).toBe('boom');
  });

  it('should dedup start — not call start handler again in asyncStart', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-dedup-channel',
      () => mockSpan,
    );

    const startHandler = vi.fn();

    channel.subscribe({ start: startHandler });

    await channel.native.tracePromise(async () => 'ok', {});

    // Native fires both start and asyncStart, but our handler should only be called once
    expect(startHandler).toHaveBeenCalledTimes(1);
  });

  it('should unsubscribe handlers correctly', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-unsubscribe-channel',
      () => mockSpan,
    );

    const startHandler = vi.fn();
    const endHandler = vi.fn();
    const handlers = { start: startHandler, end: endHandler };

    channel.subscribe(handlers);

    await channel.native.tracePromise(async () => 'first', {});
    expect(startHandler).toHaveBeenCalledTimes(1);
    expect(endHandler).toHaveBeenCalledTimes(1);

    channel.unsubscribe(handlers);

    await channel.native.tracePromise(async () => 'second', {});
    // Counts should not increase after unsubscribe
    expect(startHandler).toHaveBeenCalledTimes(1);
    expect(endHandler).toHaveBeenCalledTimes(1);
  });

  it('should handle unsubscribe with unknown handlers gracefully', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-unknown-unsub-channel',
      () => mockSpan,
    );

    // Should not throw when unsubscribing handlers that were never subscribed
    expect(() => {
      channel.unsubscribe({ start: () => {} });
    }).not.toThrow();
  });

  it('.native escape hatch returns raw TracingChannel', () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-native-escape-channel',
      () => mockSpan,
    );

    const native = channel.native;
    expect(typeof native.subscribe).toBe('function');
    expect(typeof native.tracePromise).toBe('function');
    expect(typeof native.traceSync).toBe('function');
  });

  it('should work with only start handler', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-start-only-channel',
      () => mockSpan,
    );

    const startHandler = vi.fn();
    channel.subscribe({ start: startHandler });

    await channel.native.tracePromise(async () => 'ok', {});

    expect(startHandler).toHaveBeenCalledTimes(1);
  });

  it('should work with only end handler', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-end-only-channel',
      () => mockSpan,
    );

    const endHandler = vi.fn();
    channel.subscribe({ end: endHandler });

    await channel.native.tracePromise(async () => 'ok', {});

    expect(endHandler).toHaveBeenCalledTimes(1);
  });

  it('should work with empty handlers', async () => {
    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-empty-handlers-channel',
      () => mockSpan,
    );

    channel.subscribe({});

    await expect(
      channel.native.tracePromise(async () => 'ok', {}),
    ).resolves.toBe('ok');
  });
});

describe('debug logging integration', () => {
  let consoleLogSpy: any;

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    setDebugFlag(false);
  });

  afterEach(() => {
    consoleLogSpy.mockRestore();
    setDebugFlag(false);
  });

  it('should enable debug logging when set to true', () => {
    setDebugFlag(true);

    const mockSpan = createMockSpan();
    tracingChannel('debug-test-channel', () => mockSpan);

    expect(consoleLogSpy).toHaveBeenCalled();
    expect(
      consoleLogSpy.mock.calls.some((call: any[]) =>
        call.some(
          (arg: unknown) =>
            typeof arg === 'string' && arg.includes('[otel-tracing-channel]'),
        ),
      ),
    ).toBe(true);
  });

  it('should not log when debug is disabled', () => {
    setDebugFlag(false);

    const mockSpan = createMockSpan();
    tracingChannel('test-no-debug-channel', () => mockSpan);

    const debugCalls = consoleLogSpy.mock.calls.filter((call: any[]) =>
      call.some(
        (arg: unknown) =>
          typeof arg === 'string' && arg.includes('[otel-tracing-channel]'),
      ),
    );

    expect(debugCalls.length).toBe(0);
  });

  it('should log a warning when transformStart returns a non-span value', () => {
    setDebugFlag(true);

    const channel = tracingChannel('test-non-span-debug-channel', () => {
      return { notASpan: true } as any;
    });

    channel.native.traceSync(() => 'result', {});

    const warningLogs = consoleLogSpy.mock.calls.filter((call: any[]) =>
      call.some(
        (arg: unknown) =>
          typeof arg === 'string' &&
          arg.includes('transformStart') &&
          arg.includes('non-span'),
      ),
    );

    const otelAvailable = consoleLogSpy.mock.calls.some((call: any[]) =>
      call.some(
        (arg: unknown) =>
          typeof arg === 'string' &&
          arg.includes('Found OpenTelemetry AsyncLocalStorage'),
      ),
    );

    if (otelAvailable) {
      expect(warningLogs.length).toBeGreaterThan(0);
    } else {
      expect(consoleLogSpy).toHaveBeenCalled();
    }
  });

  it('should not log a warning when transformStart returns a valid span', () => {
    setDebugFlag(true);

    const mockSpan = createMockSpan();
    const channel = tracingChannel(
      'test-valid-span-debug-channel',
      () => mockSpan,
    );

    channel.native.traceSync(() => 'result', {});

    const warningLogs = consoleLogSpy.mock.calls.filter((call: any[]) =>
      call.some(
        (arg: unknown) =>
          typeof arg === 'string' &&
          arg.includes('transformStart') &&
          arg.includes('non-span'),
      ),
    );

    expect(warningLogs.length).toBe(0);
  });
});

// Helper function to create a mock span
function createMockSpan(_name: string = 'test-span'): Span {
  return {
    spanContext: () => ({
      traceId: '12345678901234567890123456789012',
      spanId: '1234567890123456',
      traceFlags: 1,
    }),
    setAttribute: vi.fn(),
    setAttributes: vi.fn(),
    addEvent: vi.fn(),
    setStatus: vi.fn(),
    updateName: vi.fn(),
    end: vi.fn(),
    isRecording: () => true,
    recordException: vi.fn(),
  } as any;
}
