import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Exit, Layer } from "effect";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerProvider, unregisterProvider } from "../providers/shared/registry.js";
import { VisionProvider } from "../providers/shared/service.js";
import { runEffectExit } from "../testing/effect-helpers.js";
import { fullAnnotation } from "./presets.js";
import { runPipeline } from "./runtime.js";

describe("fullAnnotation review artifact", () => {
  const tempDirs: string[] = [];
  const providerName = "review-artifact-e2e-provider";
  let callCount = 0;

  registerProvider(providerName, () =>
    Layer.succeed(VisionProvider, {
      name: providerName,
      displayName: "Review Artifact E2E Provider",
      analyze: () => {
        callCount += 1;
        return Effect.succeed({
          provider: providerName,
          model: "mock-model",
          durationMs: 5,
          response:
            callCount === 1
              ? JSON.stringify({
                  issues: [
                    {
                      id: 1,
                      description: "Hero text is clipped on mobile.",
                      severity: "high",
                      region: { x: 100000, y: 100000, width: 120, height: 90 },
                      suggestedFix: "Reduce the mobile heading size.",
                    },
                  ],
                })
              : JSON.stringify([
                  {
                    tool: "draw_rectangle",
                    params: { start: "A1", end: "B1", style: "error", label: "Hero" },
                  },
                ]),
        });
      },
      isAvailable: () => Effect.succeed(true),
      listModels: () => Effect.succeed(["mock-model"]),
      hasModel: () => Effect.succeed(true),
      normalizeModel: (model: string) => model,
    }),
  );

  const server = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        '<!doctype html><html><body><main style="font-size:64px">Hero text</main></body></html>',
        { headers: { "content-type": "text/html" } },
      ),
  });

  afterAll(async () => {
    await server.stop();
    unregisterProvider(providerName);
    await Promise.all(tempDirs.map(async (dir) => rm(dir, { recursive: true, force: true })));
  });

  test("emits static review HTML, raw review data, and crops from the full pipeline", async () => {
    callCount = 0;
    const testDir = mkdtempSync(join(tmpdir(), "review-artifact-e2e-"));
    tempDirs.push(testDir);

    const exit = await runEffectExit(
      runPipeline(
        fullAnnotation(
          server.url.href,
          { width: 320, height: 568, deviceScaleFactor: 2, isMobile: true },
          providerName,
        ),
        testDir,
      ),
    );

    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) {
      const review = Object.values(exit.value.artifacts).find(
        (artifact) => artifact.type === "review",
      );
      expect(review).toBeDefined();
      expect(review?.path.endsWith("10-review.html")).toBe(true);
      expect(existsSync(review?.path ?? "")).toBe(true);

      const sessionDir = exit.value.sessionDir;
      const reviewDir = join(sessionDir, "mobile-320x568");
      const reviewDataPath = join(reviewDir, "10-review-data.json");
      const cropPath = join(reviewDir, "review-crops", "issue-1.png");

      expect(existsSync(reviewDataPath)).toBe(true);
      expect(existsSync(cropPath)).toBe(true);

      const html = readFileSync(review?.path ?? "", "utf8");
      expect(html).toContain("Hero text is clipped");
      expect(html).toContain("01-screenshot.png");
      expect(html).toContain("07-annotated.png");
      expect(html).toContain("10-review-data.json");

      const data = JSON.parse(readFileSync(reviewDataPath, "utf8"));
      expect(data.issues[0].region.x + data.issues[0].region.width).toBeLessThanOrEqual(
        data.image.width,
      );
      expect(data.issues[0].region.y + data.issues[0].region.height).toBeLessThanOrEqual(
        data.image.height,
      );
      expect(data.issues[0].regionWasClamped).toBe(true);
      expect(data.issues[0].cropPath).toBe("review-crops/issue-1.png");
    }
  });
});
