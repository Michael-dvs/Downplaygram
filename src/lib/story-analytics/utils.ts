/**
 * Downplaygram Story Analytics - Shared Core Utilities & Guardrails
 * Zero external dependencies. Strict DOM isolation & kill-switch guards.
 */

export const STORY_SIDEBAR_TAG = 'downplaygram-story-sidebar';
export const STORY_ANALYTICS_ENVELOPE_CHANNEL = 'story-analytics';
export const STORY_ANALYTICS_SOURCE = 'downplaygram';
export const STORY_ANALYTICS_VERSION = 1;

/**
 * Guardrail B: Safe node removal helper
 * The ONLY node removal helper allowed for extension DOM nodes.
 * Never throws into host page.
 */
export function safeRemoveNode(node: Element | null | undefined): void {
  try {
    if (!node) return;
    if (typeof node.remove === 'function') {
      node.remove();
    } else if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
  } catch {
    // Never throw into the host page
  }
}

let isDebugEnabled = false;

export function setStoryAnalyticsDebug(enabled: boolean): void {
  isDebugEnabled = enabled;
}

export function logStoryAnalytics(...args: unknown[]): void {
  if (isDebugEnabled) {
    console.log('[Downplaygram]', ...args);
  }
}

export function warnStoryAnalytics(...args: unknown[]): void {
  console.warn('[Downplaygram]', ...args);
}

/**
 * Guardrail J: Fail-safe Kill Switch
 * Auto-disables after 5 consecutive errors within 60 seconds.
 */
export class KillSwitch {
  private errorTimestamps: number[] = [];
  private disabled = false;
  private readonly threshold: number;
  private readonly windowMs: number;
  private onTrigger?: () => void;

  constructor(threshold = 5, windowMs = 60000, onTrigger?: () => void) {
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.onTrigger = onTrigger;
  }

  public recordError(err?: unknown): boolean {
    const now = Date.now();
    this.errorTimestamps = this.errorTimestamps.filter((t) => now - t < this.windowMs);
    this.errorTimestamps.push(now);

    if (this.errorTimestamps.length >= this.threshold && !this.disabled) {
      this.disabled = true;
      warnStoryAnalytics('Kill-switch triggered: Story Analytics auto-disabled for this tab session due to repeated errors.');
      if (this.onTrigger) {
        try {
          this.onTrigger();
        } catch {
          // Swallow callback error
        }
      }
    }
    return this.disabled;
  }

  public isDisabled(): boolean {
    return this.disabled;
  }

  public reset(): void {
    this.errorTimestamps = [];
    this.disabled = false;
  }
}

/**
 * Guardrail G: Interceptor Relay Envelope
 */
export interface StoryAnalyticsEnvelope<T = unknown> {
  source: typeof STORY_ANALYTICS_SOURCE;
  channel: typeof STORY_ANALYTICS_ENVELOPE_CHANNEL;
  v: typeof STORY_ANALYTICS_VERSION;
  type: string;
  payload: T;
}

export function isStoryAnalyticsEnvelope(eventData: unknown): eventData is StoryAnalyticsEnvelope {
  if (!eventData || typeof eventData !== 'object') return false;
  const env = eventData as Record<string, unknown>;
  return (
    env.source === STORY_ANALYTICS_SOURCE &&
    env.channel === STORY_ANALYTICS_ENVELOPE_CHANNEL &&
    env.v === STORY_ANALYTICS_VERSION &&
    typeof env.type === 'string'
  );
}
