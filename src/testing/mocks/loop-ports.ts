/**
 * Mock LoopPorts for engine and boundary tests.
 *
 * Mirrors the audit-ports mock conventions: a single factory returning fully
 * populated ports plus a `recorded` log of every port interaction. Tests
 * script behavior via `LoopPortsScript` and/or override individual ports.
 */

import type { CodeLocation } from "../../core/types.js";
import type {
  AppliedFix,
  CaptureOutcome,
  CaptureSpec,
  FixRequest,
  HumanResponse,
  LocateRequest,
  LoopEvent,
  LoopPorts,
  LoopResult,
  ReviewRequest,
} from "../../loop/types.js";
import { Effect } from "effect";
import { createCaptureOutcome } from "../factories.js";
import { createFixedClock } from "./audit-ports.js";

export type RecordedLoopPortCalls = {
  readonly events: LoopEvent[];
  readonly captures: CaptureSpec[];
  readonly locates: LocateRequest[];
  readonly fixes: FixRequest[];
  readonly reviews: ReviewRequest[];
  readonly persisted: LoopResult[];
};

export type LoopPortsScript = {
  /** Sequential capture outcomes per iteration; the last entry repeats when exhausted */
  readonly captures?: readonly CaptureOutcome[];
  /** Locations attached to every issue passed to locate (default: none) */
  readonly locations?: readonly CodeLocation[];
  /** Sequential review responses; the last entry repeats; default: skip */
  readonly reviewResponses?: readonly HumanResponse[];
};

/**
 * Create fully populated mock loop ports.
 *
 * Note: ports replaced via `overrides` bypass the recorder for that port.
 */
export function createLoopPorts(
  script: LoopPortsScript = {},
  overrides: Partial<LoopPorts> = {},
): { ports: LoopPorts; recorded: RecordedLoopPortCalls } {
  const recorded: RecordedLoopPortCalls = {
    events: [],
    captures: [],
    locates: [],
    fixes: [],
    reviews: [],
    persisted: [],
  };
  const clock = createFixedClock();
  let captureIndex = 0;
  let reviewIndex = 0;

  function nextScripted<T>(entries: readonly T[] | undefined, index: number): T | undefined {
    if (entries === undefined || entries.length === 0) {
      return undefined;
    }
    return entries[Math.min(index, entries.length - 1)];
  }

  const ports: LoopPorts = {
    capture: (spec) =>
      Effect.sync(() => {
        recorded.captures.push(spec);
        const outcome = nextScripted(script.captures, captureIndex) ?? createCaptureOutcome();
        captureIndex++;
        return outcome;
      }),
    locate: (req) =>
      Effect.sync(() => {
        recorded.locates.push(req);
        return req.issues.map((issue) => ({ issue, locations: script.locations ?? [] }));
      }),
    fix: (req) =>
      Effect.sync(() => {
        recorded.fixes.push(req);
        return {
          issue: req.issue,
          location: req.location,
          action: "auto",
          timestamp: clock.now(),
        } satisfies AppliedFix;
      }),
    review: (req) =>
      Effect.sync(() => {
        recorded.reviews.push(req);
        return (
          nextScripted(script.reviewResponses, reviewIndex++) ??
          ({ action: "skip" } satisfies HumanResponse)
        );
      }),
    persist: (result) =>
      Effect.sync(() => {
        recorded.persisted.push(result);
      }),
    onEvent: (event) => {
      recorded.events.push(event);
    },
    clock,
    ...overrides,
  };

  return { ports, recorded };
}
