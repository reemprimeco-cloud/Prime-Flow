import { describe, expect, it } from "vitest";

/**
 * Runs prime-pricing-engine.test.ts — the engine's golden cases, kept exactly
 * as delivered (a plain `assert` script) — inside `vitest run`. Any failed
 * assertion there throws on import and fails this test.
 */
describe("Prime pricing engine — golden cases", () => {
  it("passes every case in prime-pricing-engine.test.ts", async () => {
    await expect(import("./prime-pricing-engine.test")).resolves.toBeDefined();
  });
});
