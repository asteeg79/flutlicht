import { describe, expect, it } from "vitest";
import { finalizationPending, unfinalizedMatchdays } from "../src";

const finals = new Map([9, 7, 8].map((md) => [md, new Date()]));

describe("Zwischen finalen Punkten und Tick (KONZEPT 9)", () => {
  it("nennt finale Spieltage ohne Eintrag des Ticks, aufsteigend", () => {
    expect(unfinalizedMatchdays(finals, new Set(["final:8"]))).toEqual([7, 9]);
    expect(
      unfinalizedMatchdays(finals, new Set(["final:7", "final:8", "final:9"])),
    ).toEqual([]);
  });

  it("wartet nur auf Spieltage, an denen der Manager gewertet wird", () => {
    expect(finalizationPending({ firstMatchday: 8 }, [8])).toBe(true);
    expect(finalizationPending({ firstMatchday: 9 }, [7, 8])).toBe(false);
    expect(finalizationPending({ firstMatchday: 8 }, [])).toBe(false);
  });
});
