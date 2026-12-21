import { describe, expect, it } from "vitest";

import { migrateElement } from "../src/migrate.js";
import { RepairLog } from "../src/validate.js";
import "../src/types/index.js";

describe("linkcard element schema v5", () => {
  it("validates a v5 linkcard element while preserving unknown keys", () => {
    const log = new RepairLog();
    const result = migrateElement(
      {
        id: "lc-1",
        type: "linkcard",
        x: 10,
        y: 20,
        width: 400,
        height: 240,
        url: "https://scholar.google.com/citations?user=1",
        title: "Google Scholar",
        description: "Academic search",
        unknownFutureField: "keep-me",
      },
      log,
      5,
    );
    const el = result.element as Record<string, unknown>;
    expect(el.type).toBe("linkcard");
    expect(el.hostname).toBe("scholar.google.com");
    expect(el.title).toBe("Google Scholar");
    expect(el.description).toBe("Academic search");
    expect(el.unknownFutureField).toBe("keep-me");
  });

  it("migrates a v4 rectangle element to v5 preserving unknown keys", () => {
    const log = new RepairLog();
    const result = migrateElement(
      {
        id: "r-1",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        futureKey: 42,
      },
      log,
      4,
    );
    const el = result.element as Record<string, unknown>;
    expect(el.type).toBe("rectangle");
    expect(el.futureKey).toBe(42);
  });
});
