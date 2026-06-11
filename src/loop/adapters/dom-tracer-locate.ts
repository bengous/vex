/**
 * Default locate adapter: DOM tracer strategy over the project's codebase.
 *
 * Assembles the LocatorContext from the explicit LocateRequest (no artifact
 * scanning) and maps LocatorError into the loop error channel.
 */

import type { LocatorContext } from "../../locator/types.js";
import type { LoopPorts } from "../types.js";
import { Effect } from "effect";
import { createResolverWithStrategies } from "../../locator/resolver.js";
import { DEFAULT_FILE_PATTERNS, domTracerStrategy } from "../../locator/strategies/dom-tracer.js";
import { LoopError } from "../types.js";

/**
 * Create the default locate port backed by the DOM tracer strategy.
 */
export function createDomTracerLocate(): LoopPorts["locate"] {
  const resolver = createResolverWithStrategies([domTracerStrategy]);

  return (req) => {
    const ctx: LocatorContext = {
      projectRoot: req.projectRoot,
      filePatterns: DEFAULT_FILE_PATTERNS,
      ...(req.dom !== undefined ? { domSnapshot: req.dom } : {}),
    };

    return resolver.locateAll(req.issues, ctx).pipe(
      Effect.map((batch) => batch.results.map((r) => ({ issue: r.issue, locations: r.locations }))),
      Effect.mapError((e) => new LoopError({ phase: "locate", detail: e.message, cause: e })),
    );
  };
}
