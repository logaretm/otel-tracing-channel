/**
 * Internal symbol used to deduplicate start/asyncStart calls.
 * Set on the data object when the `start` hook fires,
 * so `asyncStart` can skip if `start` already ran.
 */
export const STARTED: unique symbol = Symbol('otel-tracing-channel:started');
