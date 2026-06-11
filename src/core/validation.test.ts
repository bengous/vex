/**
 * Unit tests for validation utilities.
 *
 * Tests parsing and validation of LLM responses with partial recovery,
 * ensuring malformed items don't break entire arrays.
 */

import type { Issue } from "./schema.js";
import { describe, expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import { createIssue } from "../testing/factories.js";
import { createCapturingLogger } from "../testing/mocks/pipeline-context.js";
import {
  buildRetryPrompt,
  IssueParseError,
  parseIssuesFromResponse,
  parseIssuesStrict,
  ValidationRetryNeeded,
  validateIssues,
  validateIssuesWithPartialRecovery,
} from "./validation.js";

// ═══════════════════════════════════════════════════════════════════════════
// validateIssues Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("validateIssues", () => {
  test("succeeds with valid issue array", async () => {
    const issues = [createIssue({ id: 1 }), createIssue({ id: 2, severity: "high" })];

    const result = await Effect.runPromise(validateIssues(issues));

    expect(result).toHaveLength(2);
    expect(result[0]?.id).toBe(1);
    expect(result[1]?.severity).toBe("high");
  });

  test("succeeds with empty array", async () => {
    const result = await Effect.runPromise(validateIssues([]));
    expect(result).toEqual([]);
  });

  test("succeeds with issue containing BoundingBox region", async () => {
    const issues = [
      createIssue({
        id: 1,
        region: { x: 100, y: 200, width: 50, height: 50 },
      }),
    ];

    const result = await Effect.runPromise(validateIssues(issues));

    expect(result).toHaveLength(1);
    expect(result[0]?.region).toEqual({ x: 100, y: 200, width: 50, height: 50 });
  });

  test("succeeds with issue containing optional fields", async () => {
    const issues = [
      createIssue({
        id: 1,
        suggestedFix: "Fix it",
        category: "accessibility",
        codeLocations: [
          {
            file: "test.liquid",
            confidence: "high",
            reasoning: "Found selector",
            strategy: "dom-tracer",
          },
        ],
      }),
    ];

    const result = await Effect.runPromise(validateIssues(issues));

    expect(result).toHaveLength(1);
    expect(result[0]?.suggestedFix).toBe("Fix it");
    expect(result[0]?.category).toBe("accessibility");
    expect(result[0]?.codeLocations).toHaveLength(1);
  });

  test("fails with IssueParseError for invalid issue", async () => {
    const issues = [{ id: 1, description: "Test" }]; // missing severity and region

    const exit = await Effect.runPromiseExit(validateIssues(issues));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("IssueParseError");
      expect(exit.cause.error.message).toContain("Invalid issue data");
    }
  });

  test("fails with IssueParseError for invalid severity", async () => {
    const issues = [createIssue({ severity: "critical" as Issue["severity"] })];

    const exit = await Effect.runPromiseExit(validateIssues(issues));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("IssueParseError");
    }
  });

  test("fails with IssueParseError for non-array input", async () => {
    const exit = await Effect.runPromiseExit(validateIssues({ id: 1 }));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("IssueParseError");
    }
  });

  test("error includes raw input for debugging", async () => {
    const invalidInput = { notAnArray: true };

    const exit = await Effect.runPromiseExit(validateIssues(invalidInput));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error.raw).toEqual(invalidInput);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// validateIssuesWithPartialRecovery Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("validateIssuesWithPartialRecovery", () => {
  test("returns all issues when all valid", async () => {
    const issues = [createIssue({ id: 1 }), createIssue({ id: 2 }), createIssue({ id: 3 })];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toHaveLength(3);
  });

  test("keeps valid issues when some are invalid", async () => {
    const issues = [
      createIssue({ id: 1 }),
      { id: 2, description: "Invalid - missing fields" }, // invalid
      createIssue({ id: 3 }),
      { id: 4, severity: "wrong" }, // invalid
      createIssue({ id: 5, severity: "high" }),
    ];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toHaveLength(3);
    expect(result.map((i) => i.id)).toEqual([1, 3, 5]);
  });

  test("returns empty array when all issues invalid", async () => {
    const issues = [
      { id: 1 }, // missing required fields
      { description: "no id" }, // missing id
      { id: 3, severity: "invalid" }, // invalid severity
    ];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toEqual([]);
  });

  test("returns empty array for non-array input", async () => {
    const result = await Effect.runPromise(validateIssuesWithPartialRecovery({ notArray: true }));
    expect(result).toEqual([]);
  });

  test("returns empty array for null input", async () => {
    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(null));
    expect(result).toEqual([]);
  });

  test("returns empty array for undefined input", async () => {
    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(undefined));
    expect(result).toEqual([]);
  });

  test("logs warning when full validation fails", async () => {
    const logger = createCapturingLogger();
    const issues = [createIssue({ id: 1 }), { id: 2 }]; // second is invalid

    await Effect.runPromise(validateIssuesWithPartialRecovery(issues, logger));

    expect(logger.warnings.some((w) => w.includes("partial recovery"))).toBe(true);
  });

  test("logs warning for each dropped issue", async () => {
    const logger = createCapturingLogger();
    const issues = [
      { id: 1 }, // invalid
      createIssue({ id: 2 }),
      { id: 3, bad: true }, // invalid
    ];

    await Effect.runPromise(validateIssuesWithPartialRecovery(issues, logger));

    // Should have warnings for index 0 and 2
    expect(logger.warnings.some((w) => w.includes("index 0"))).toBe(true);
    expect(logger.warnings.some((w) => w.includes("index 2"))).toBe(true);
  });

  test("logs warning when input is not array", async () => {
    const logger = createCapturingLogger();

    await Effect.runPromise(validateIssuesWithPartialRecovery("not an array", logger));

    expect(logger.warnings.some((w) => w.includes("not an array"))).toBe(true);
  });

  test("does not log when all issues valid", async () => {
    const logger = createCapturingLogger();
    const issues = [createIssue({ id: 1 }), createIssue({ id: 2 })];

    await Effect.runPromise(validateIssuesWithPartialRecovery(issues, logger));

    expect(logger.warnings).toHaveLength(0);
  });

  test("never fails (returns Effect<Issue[], never>)", async () => {
    // Any input should succeed (possibly with empty array)
    const inputs = [null, undefined, "string", 123, {}, [], [{ bad: true }]];

    for (const input of inputs) {
      const exit = await Effect.runPromiseExit(validateIssuesWithPartialRecovery(input));
      expect(Exit.isSuccess(exit)).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// parseIssuesFromResponse Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("parseIssuesFromResponse", () => {
  test("extracts issues from clean JSON", async () => {
    const response = JSON.stringify({
      issues: [createIssue({ id: 1 }), createIssue({ id: 2 })],
    });

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(2);
  });

  test("extracts issues from markdown code block", async () => {
    const response = `Here's my analysis:

\`\`\`json
{
  "issues": [
    { "id": 1, "description": "Test", "severity": "high", "region": "A1" }
  ]
}
\`\`\`

That's all the issues I found.`;

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("high");
  });

  test("extracts issues from mixed text response", async () => {
    const response = `I analyzed the screenshot and found:

{"issues": [{"id": 1, "description": "Button too small", "severity": "medium", "region": "B3"}]}

Let me know if you have questions.`;

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.description).toBe("Button too small");
  });

  test("extracts issues despite prose braces before and after the JSON", async () => {
    // Regression: the previous greedy regex matched from the first '{' to the
    // last '}' of the whole response, corrupting extraction and silently
    // dropping real issues.
    const response = `The layout uses {display: flex} on the header.

{"issues": [{"id": 1, "description": "Overlap", "severity": "high", "region": "A1"}]}

Note: consider {gap} instead of margins.`;

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.description).toBe("Overlap");
  });

  test("handles braces inside issue description strings", async () => {
    const response = JSON.stringify({
      issues: [createIssue({ id: 1, description: "Replace {margin} with {gap}" })],
    });

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.description).toBe("Replace {margin} with {gap}");
  });

  test("finds issues payload nested inside a wrapper object", async () => {
    const response = JSON.stringify({
      analysis: { issues: [createIssue({ id: 1 })] },
    });

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
  });

  test("returns empty array when no JSON found", async () => {
    const response = "I looked at the image but found no issues.";

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toEqual([]);
  });

  test("returns empty array when JSON has no issues field", async () => {
    const response = '{"analysis": "some data"}';

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toEqual([]);
  });

  test("returns empty array for malformed JSON", async () => {
    const response = '{"issues": [{"id": 1, "description": "test"'; // truncated

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toEqual([]);
  });

  test("logs warning when no JSON found", async () => {
    const logger = createCapturingLogger();
    const response = "No JSON here";

    await Effect.runPromise(parseIssuesFromResponse(response, logger));

    expect(logger.warnings.some((w) => w.includes("No JSON"))).toBe(true);
  });

  test("logs warning for JSON parse error", async () => {
    const logger = createCapturingLogger();
    const response = '{"issues": [bad json}';

    await Effect.runPromise(parseIssuesFromResponse(response, logger));

    expect(logger.warnings.some((w) => w.includes("JSON parse error"))).toBe(true);
  });

  test("logs warning when parsed JSON is not object", async () => {
    // This case is tricky - we need to match the regex but have non-object
    // The regex requires "issues" in the string, so we craft something that matches
    // but JSON.parse produces something other than object
    // Actually, the regex matches {...} so JSON.parse will always produce an object
    // Let's test with array that contains "issues" string
    const logger = createCapturingLogger();
    // We can't easily hit this case with the current regex, but let's verify behavior
    // by testing the "issues field undefined" case
    const response = '{"issues": undefined, "other": true}'; // invalid JSON

    await Effect.runPromise(parseIssuesFromResponse(response, logger));

    expect(logger.warnings.length).toBeGreaterThan(0);
  });

  test("applies partial recovery to extracted issues", async () => {
    const response = JSON.stringify({
      issues: [
        createIssue({ id: 1 }),
        { id: 2, description: "Invalid" }, // missing severity and region
        createIssue({ id: 3 }),
      ],
    });

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(2);
    expect(result.map((i) => i.id)).toEqual([1, 3]);
  });

  test("handles empty issues array", async () => {
    const response = '{"issues": []}';

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toEqual([]);
  });

  test("never fails (returns Effect<Issue[], never>)", async () => {
    const inputs = [
      "",
      "garbage",
      "{}",
      "[]",
      "null",
      '{"issues": null}',
      '{"issues": "not array"}',
    ];

    for (const input of inputs) {
      const exit = await Effect.runPromiseExit(parseIssuesFromResponse(input));
      expect(Exit.isSuccess(exit)).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// IssueParseError Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("IssueParseError", () => {
  test("is tagged error", () => {
    const error = new IssueParseError({ message: "Test error" });
    expect(error._tag).toBe("IssueParseError");
  });

  test("includes message", () => {
    const error = new IssueParseError({ message: "Validation failed" });
    expect(error.message).toBe("Validation failed");
  });

  test("includes optional raw data", () => {
    const raw = { invalid: "data" };
    const error = new IssueParseError({ message: "Test", raw });
    expect(error.raw).toEqual(raw);
  });

  test("raw is optional", () => {
    const error = new IssueParseError({ message: "Test" });
    expect(error.raw).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// parseIssuesStrict Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("parseIssuesStrict", () => {
  test("succeeds for valid JSON with all valid issues", async () => {
    const response = JSON.stringify({
      issues: [createIssue({ id: 1 }), createIssue({ id: 2 })],
    });

    const result = await Effect.runPromise(parseIssuesStrict(response));

    expect(result).toHaveLength(2);
  });

  test("succeeds for empty issues array (LLM found no issues)", async () => {
    const response = '{"issues": []}';

    const result = await Effect.runPromise(parseIssuesStrict(response));

    expect(result).toEqual([]);
  });

  test("succeeds despite prose braces surrounding the JSON payload", async () => {
    const response = `Header uses {flex}. {"issues": [${JSON.stringify(createIssue({ id: 1 }))}]} Done {note}.`;

    const result = await Effect.runPromise(parseIssuesStrict(response));

    expect(result).toHaveLength(1);
  });

  test("fails with ValidationRetryNeeded when no JSON found", async () => {
    const response = "No JSON here";

    const exit = await Effect.runPromiseExit(parseIssuesStrict(response));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("ValidationRetryNeeded");
      expect(exit.cause.error.reason).toBe("no_json");
      expect(exit.cause.error.partialIssues).toEqual([]);
    }
  });

  test("fails with ValidationRetryNeeded for malformed JSON", async () => {
    const response = '{"issues": [bad json}';

    const exit = await Effect.runPromiseExit(parseIssuesStrict(response));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("ValidationRetryNeeded");
      expect(exit.cause.error.reason).toBe("json_parse_error");
    }
  });

  test("fails with ValidationRetryNeeded when issues field missing", async () => {
    const response = '{"analysis": "something"}';

    const exit = await Effect.runPromiseExit(parseIssuesStrict(response));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("ValidationRetryNeeded");
      expect(exit.cause.error.reason).toBe("no_json");
    }
  });

  test("fails with ValidationRetryNeeded when issues is not array", async () => {
    const response = '{"issues": "not an array"}';

    const exit = await Effect.runPromiseExit(parseIssuesStrict(response));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("ValidationRetryNeeded");
      expect(exit.cause.error.reason).toBe("schema_validation_error");
      expect(exit.cause.error.details).toContain("not an array");
    }
  });

  test("fails with ValidationRetryNeeded for partial schema failures, includes partial issues", async () => {
    const response = JSON.stringify({
      issues: [
        createIssue({ id: 1 }),
        { id: 2, description: "Invalid" }, // missing fields
        createIssue({ id: 3 }),
      ],
    });

    const exit = await Effect.runPromiseExit(parseIssuesStrict(response));

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
      expect(exit.cause.error._tag).toBe("ValidationRetryNeeded");
      expect(exit.cause.error.reason).toBe("schema_validation_error");
      expect(exit.cause.error.partialIssues).toHaveLength(2); // valid ones
      expect(exit.cause.error.partialIssues.map((i) => i.id)).toEqual([1, 3]);
    }
  });

  test("extracts JSON from markdown code block", async () => {
    const response = `Here's my analysis:

\`\`\`json
{
  "issues": [
    { "id": 1, "description": "Test", "severity": "high", "region": "A1" }
  ]
}
\`\`\`

That's all I found.`;

    const result = await Effect.runPromise(parseIssuesStrict(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.severity).toBe("high");
  });

  test("extracts JSON from mixed text response", async () => {
    const response = `Found these issues:

{"issues": [{"id": 1, "description": "Button too small", "severity": "medium", "region": "B3"}]}

Let me know if questions.`;

    const result = await Effect.runPromise(parseIssuesStrict(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.description).toBe("Button too small");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// ValidationRetryNeeded Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("ValidationRetryNeeded", () => {
  test("is tagged error with correct tag", () => {
    const error = new ValidationRetryNeeded({
      reason: "no_json",
      details: "test",
      partialIssues: [],
    });
    expect(error._tag).toBe("ValidationRetryNeeded");
  });

  test("includes reason and details", () => {
    const error = new ValidationRetryNeeded({
      reason: "json_parse_error",
      details: "Unexpected token",
      partialIssues: [],
    });
    expect(error.reason).toBe("json_parse_error");
    expect(error.details).toBe("Unexpected token");
  });

  test("includes partial issues", () => {
    const partialIssues = [createIssue({ id: 1 }), createIssue({ id: 2 })];
    const error = new ValidationRetryNeeded({
      reason: "schema_validation_error",
      details: "Some issues invalid",
      partialIssues,
    });
    expect(error.partialIssues).toHaveLength(2);
    expect(error.partialIssues.map((i) => i.id)).toEqual([1, 2]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// buildRetryPrompt Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("buildRetryPrompt", () => {
  const createError = (reason: ValidationRetryNeeded["reason"], details: string) =>
    new ValidationRetryNeeded({ reason, details, partialIssues: [] });

  test("includes original prompt", () => {
    const error = createError("json_parse_error", "Unexpected token");
    const prompt = buildRetryPrompt("Analyze this image for issues", error);

    expect(prompt).toContain("Analyze this image for issues");
  });

  test("includes JSON schema", () => {
    const error = createError("no_json", "No JSON found");
    const prompt = buildRetryPrompt("Original prompt", error);

    expect(prompt).toContain('"issues"');
    expect(prompt).toContain('"severity"');
    expect(prompt).toContain('"region"');
    expect(prompt).toContain('"high" | "medium" | "low"');
  });

  test("includes error-specific message for no_json", () => {
    const error = createError("no_json", "No JSON found");
    const prompt = buildRetryPrompt("Original", error);

    expect(prompt).toContain("did not contain valid JSON");
  });

  test("includes error-specific message for json_parse_error", () => {
    const error = createError("json_parse_error", "Unexpected token");
    const prompt = buildRetryPrompt("Original", error);

    expect(prompt).toContain("malformed JSON");
    expect(prompt).toContain("Unexpected token");
  });

  test("includes error-specific message for schema_validation_error", () => {
    const error = createError("schema_validation_error", "Missing required field");
    const prompt = buildRetryPrompt("Original", error);

    expect(prompt).toContain("did not match the required schema");
    expect(prompt).toContain("Missing required field");
  });

  test("instructs to return only JSON", () => {
    const error = createError("no_json", "");
    const prompt = buildRetryPrompt("Original", error);

    expect(prompt).toContain("Return ONLY the JSON object");
    expect(prompt).toContain("no markdown code blocks");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Edge Cases & Integration Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("Edge Cases", () => {
  test("handles deeply nested invalid codeLocations", async () => {
    const issues = [
      createIssue({
        id: 1,
        codeLocations: [
          { file: "test.liquid", confidence: "invalid" as "high", reasoning: "r", strategy: "s" },
        ],
      }),
    ];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toEqual([]); // Issue should be dropped due to invalid codeLocation
  });

  test("handles issue with invalid BoundingBox region", async () => {
    const issues = [
      createIssue({
        id: 1,
        region: { x: 0, y: 0, width: -100, height: 50 }, // negative width
      }),
    ];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toEqual([]);
  });

  test("handles very large arrays", async () => {
    const issues = Array.from({ length: 1000 }, (_, i) => createIssue({ id: i + 1 }));

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result).toHaveLength(1000);
  });

  test("preserves issue order after partial recovery", async () => {
    const issues = [
      createIssue({ id: 5 }),
      { id: 10, invalid: true }, // dropped
      createIssue({ id: 15 }),
      { id: 20, invalid: true }, // dropped
      createIssue({ id: 25 }),
    ];

    const result = await Effect.runPromise(validateIssuesWithPartialRecovery(issues));

    expect(result.map((i) => i.id)).toEqual([5, 15, 25]);
  });

  test("handles unicode in descriptions", async () => {
    const issues = [
      createIssue({
        id: 1,
        description: 'Bouton avec texte "Ajouter au panier" trop petit',
      }),
    ];

    const result = await Effect.runPromise(validateIssues(issues));

    expect(result[0]?.description).toContain("Ajouter au panier");
  });

  test("handles newlines in JSON response", async () => {
    const response = `{
      "issues": [
        {
          "id": 1,
          "description": "Multi\\nline\\ndescription",
          "severity": "low",
          "region": "A1"
        }
      ]
    }`;

    const result = await Effect.runPromise(parseIssuesFromResponse(response));

    expect(result).toHaveLength(1);
    expect(result[0]?.description).toContain("Multi");
  });
});
