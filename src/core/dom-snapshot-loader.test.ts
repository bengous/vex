import type { DOMSnapshot } from "./types.js";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDOMSnapshot } from "./dom-snapshot-loader.js";
import { ARTIFACT_NAMES } from "./types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "vex-dom-loader-test-"));
  tempDirs.push(dir);
  return dir;
}

function createSnapshot(url: string): DOMSnapshot {
  return {
    url,
    timestamp: new Date().toISOString(),
    viewport: {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      isMobile: false,
    },
    html: "<html></html>",
    elements: [],
  };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("loadDOMSnapshot", () => {
  test("loads DOM snapshot directly from session dir when present", async () => {
    const dir = makeTempDir();
    const domPath = join(dir, ARTIFACT_NAMES.dom);
    writeFileSync(domPath, JSON.stringify(createSnapshot("https://example.com")), "utf-8");

    const result = await loadDOMSnapshot(dir);
    expect(result.error).toBeUndefined();
    expect(result.path).toBe(domPath);
    expect(result.snapshot?.url).toBe("https://example.com");
  });

  test("loads snapshot containing off-screen elements with negative coordinates", async () => {
    // Regression: a single element at negative x (slide-in nav) used to fail
    // schema validation and discard the entire snapshot.
    const dir = makeTempDir();
    const snapshot: DOMSnapshot = {
      ...createSnapshot("https://example.com"),
      elements: [
        {
          tagName: "nav",
          classes: ["drawer"],
          boundingBox: { x: -300, y: 0, width: 300, height: 800 },
          computedStyles: {},
          attributes: {},
        },
      ],
    };
    writeFileSync(join(dir, ARTIFACT_NAMES.dom), JSON.stringify(snapshot), "utf-8");

    const result = await loadDOMSnapshot(dir);
    expect(result.error).toBeUndefined();
    expect(result.snapshot?.elements).toHaveLength(1);
    expect(result.snapshot?.elements[0]?.boundingBox.x).toBe(-300);
  });
});
