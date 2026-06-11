/**
 * Validation utilities for parsing LLM responses with Effect Schema.
 *
 * Implements defense-in-depth strategy:
 * 1. Schema validation catches malformed JSON
 * 2. Partial recovery keeps valid issues when some are malformed
 */

import { Data, Effect, Either, ParseResult, Schema } from "effect";
import * as S from "./schema.js";

const JsonObject = Schema.Record({ key: Schema.String, value: Schema.Unknown });

function asJsonObject(value: unknown): Record<string, unknown> | undefined {
  return Schema.is(JsonObject)(value) ? value : undefined;
}

// ═══════════════════════════════════════════════════════════════════════════
// Error Types
// ═══════════════════════════════════════════════════════════════════════════

export class IssueParseError extends Data.TaggedError("IssueParseError")<{
  readonly message: string;
  readonly raw?: unknown;
}> {}

/**
 * Error indicating validation failed and retry may help.
 * Contains details for constructing a schema-reminder retry prompt.
 */
export class ValidationRetryNeeded extends Data.TaggedError("ValidationRetryNeeded")<{
  readonly reason: "no_json" | "json_parse_error" | "schema_validation_error";
  readonly details: string;
  readonly partialIssues: S.Issue[];
}> {
  override get message(): string {
    return `Validation retry needed (${this.reason}): ${this.details}`;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Validation Functions
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Validate an array of issues from unknown input.
 *
 * Returns Effect that either succeeds with validated issues or fails
 * with IssueParseError containing formatted validation errors.
 */
export function validateIssues(raw: unknown): Effect.Effect<S.Issue[], IssueParseError> {
  return Schema.decodeUnknown(S.IssueArray)(raw).pipe(
    Effect.mapError((parseError) => {
      const formatted = formatParseError(parseError);
      return new IssueParseError({
        message: `Invalid issue data:\n${formatted}`,
        raw,
      });
    }),
  );
}

/**
 * Validate issues with partial recovery: if the full array fails validation,
 * attempt to validate each item individually and return the valid ones.
 *
 * This is useful for LLM output where most issues may be valid but one is malformed.
 * Logs warnings for dropped issues.
 */
export function validateIssuesWithPartialRecovery(
  raw: unknown,
  logger?: { warn: (msg: string) => void },
): Effect.Effect<S.Issue[]> {
  // First, check if raw is an array
  if (!Array.isArray(raw)) {
    logger?.warn("Issue data is not an array, returning empty");
    return Effect.succeed([]);
  }

  // Try validating the full array first (synchronously via decodeUnknownSync)
  const fullResult = Schema.decodeUnknownEither(S.IssueArray)(raw);

  if (Either.isRight(fullResult)) {
    return Effect.succeed(fullResult.right);
  }

  // Full validation failed - try each item individually
  logger?.warn("Full issue array validation failed, attempting partial recovery");

  const validIssues: S.Issue[] = [];
  const items: readonly unknown[] = raw;
  for (const [i, item] of items.entries()) {
    const itemResult = Schema.decodeUnknownEither(S.Issue)(item);

    if (Either.isRight(itemResult)) {
      validIssues.push(itemResult.right);
    } else {
      const error = formatParseError(itemResult.left);
      logger?.warn(`Dropped invalid issue at index ${i}: ${error}`);
    }
  }

  return Effect.succeed(validIssues);
}

/**
 * Parse issues with strict validation - FAILS if any issues found.
 * Use with Effect.orElse or Effect.catchTag for retry-then-fallback pattern.
 *
 * Failure modes:
 * - no_json: Response contains no JSON with "issues" field
 * - json_parse_error: JSON is malformed
 * - schema_validation_error: JSON parses but doesn't match Issue schema
 */
export function parseIssuesStrict(
  response: string,
): Effect.Effect<S.Issue[], ValidationRetryNeeded> {
  const extraction = extractIssuesObject(response);
  if (!extraction.found) {
    return Effect.fail(
      new ValidationRetryNeeded({
        reason: extraction.reason,
        details: extraction.details,
        partialIssues: [],
      }),
    );
  }

  const issues = extraction.object["issues"];

  // Validate strictly - fail if array validation fails or any individual issue is invalid
  if (!Array.isArray(issues)) {
    return Effect.fail(
      new ValidationRetryNeeded({
        reason: "schema_validation_error",
        details: '"issues" field is not an array',
        partialIssues: [],
      }),
    );
  }

  // Try validating the full array
  const fullResult = Schema.decodeUnknownEither(S.IssueArray)(issues);
  if (Either.isRight(fullResult)) {
    return Effect.succeed(fullResult.right);
  }

  // Full validation failed - collect partial issues for the error
  const partialIssues: S.Issue[] = [];
  for (const item of issues) {
    const itemResult = Schema.decodeUnknownEither(S.Issue)(item);
    if (Either.isRight(itemResult)) {
      partialIssues.push(itemResult.right);
    }
  }

  return Effect.fail(
    new ValidationRetryNeeded({
      reason: "schema_validation_error",
      details: formatParseError(fullResult.left),
      partialIssues,
    }),
  );
}

/**
 * Extract and validate issues from a raw LLM response string.
 *
 * 1. Extracts JSON from response (handles markdown code blocks)
 * 2. Parses JSON
 * 3. Validates with partial recovery
 */
export function parseIssuesFromResponse(
  response: string,
  logger?: { warn: (msg: string) => void },
): Effect.Effect<S.Issue[]> {
  const extraction = extractIssuesObject(response);
  if (!extraction.found) {
    if (extraction.reason === "json_parse_error") {
      logger?.warn(`JSON parse error: ${extraction.details}`);
    } else {
      logger?.warn('No JSON with "issues" found in response');
    }
    return Effect.succeed([]);
  }

  // Validate with partial recovery
  return validateIssuesWithPartialRecovery(extraction.object["issues"], logger);
}

// ═══════════════════════════════════════════════════════════════════════════
// Retry Prompt Builder
// ═══════════════════════════════════════════════════════════════════════════

const ERROR_MESSAGES: Record<ValidationRetryNeeded["reason"], string> = {
  no_json: 'Your response did not contain valid JSON with an "issues" array.',
  json_parse_error: "Your response contained malformed JSON that could not be parsed.",
  schema_validation_error: "Some issues in your response did not match the required schema.",
};

const ISSUE_SCHEMA_EXAMPLE = `{
  "issues": [
    {
      "id": 1,
      "description": "Brief description of the visual issue",
      "severity": "high" | "medium" | "low",
      "region": "A1" | {"x": number, "y": number, "width": number, "height": number},
      "suggestedFix": "Optional fix suggestion"
    }
  ]
}`;

/**
 * Build a retry prompt that reminds the LLM of the expected JSON schema.
 * Includes the original prompt plus error context and schema specification.
 */
export function buildRetryPrompt(originalPrompt: string, error: ValidationRetryNeeded): string {
  const errorMessage = ERROR_MESSAGES[error.reason];
  const detailLine = error.details.length > 0 ? `\nDetails: ${error.details}` : "";

  return `${originalPrompt}

IMPORTANT: Your previous response could not be parsed. ${errorMessage}${detailLine}

Please ensure your response contains valid JSON matching this exact schema:

${ISSUE_SCHEMA_EXAMPLE}

Return ONLY the JSON object, no markdown code blocks or additional text.`;
}

// ═══════════════════════════════════════════════════════════════════════════
// Internal Helpers
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Format a ParseError into a readable string.
 */
function formatParseError(error: ParseResult.ParseError): string {
  // Use Effect's built-in tree formatter for detailed error messages
  return ParseResult.TreeFormatter.formatErrorSync(error);
}

type IssuesExtraction =
  | { readonly found: true; readonly object: Record<string, unknown> }
  | {
      readonly found: false;
      readonly reason: "no_json" | "json_parse_error";
      readonly details: string;
    };

/**
 * Find the end index of the balanced `{...}` object starting at `start`,
 * tracking string literals so braces inside JSON strings don't count.
 * Returns -1 if the object never closes.
 */
function findBalancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i++;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Extract the first parseable JSON object with an "issues" field from a raw
 * LLM response. Scans balanced `{...}` spans instead of a greedy regex, so
 * prose braces around the payload and markdown code fences are handled.
 * Spans that parse but lack "issues" are scanned inside (nested payloads).
 */
function extractIssuesObject(response: string): IssuesExtraction {
  let parseFailure: string | undefined;
  let from = 0;

  while (from < response.length) {
    const start = response.indexOf("{", from);
    if (start === -1) {
      break;
    }
    from = start + 1;

    const end = findBalancedEnd(response, start);
    if (end === -1) {
      continue;
    }

    const candidate = response.slice(start, end + 1);
    if (!candidate.includes('"issues"')) {
      // Nothing relevant inside this span, skip past it entirely
      from = end + 1;
      continue;
    }

    try {
      const object = asJsonObject(JSON.parse(candidate));
      if (object?.["issues"] !== undefined) {
        return { found: true, object };
      }
      // Parsed but not the payload — keep scanning inside the span
    } catch (e) {
      parseFailure ??= e instanceof Error ? e.message : String(e);
    }
  }

  if (parseFailure !== undefined) {
    return { found: false, reason: "json_parse_error", details: parseFailure };
  }
  return {
    found: false,
    reason: "no_json",
    details: 'No JSON object with "issues" field found in response',
  };
}
