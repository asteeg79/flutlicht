import { describe, expect, it } from "vitest";
import { isScoredMatchday, isShadowMatchday } from "../src";
import { participation } from "../src/participation";

describe("Welche Spieltage zählen (KONZEPT 2.7, 2.8)", () => {
  it("gewertet ab dem Saisonstart, Schatten an den drei Spieltagen davor", () => {
    expect(isScoredMatchday(8, 8)).toBe(true);
    expect(isScoredMatchday(7, 8)).toBe(false);
    expect(isShadowMatchday(7, 8)).toBe(true);
    expect(isShadowMatchday(5, 8)).toBe(true);
    expect(isShadowMatchday(4, 8)).toBe(false);
    expect(isShadowMatchday(8, 8)).toBe(false);
  });

  it("je Manager: gewertet ab dem späteren von eigenem Start und Saisonstart", () => {
    expect(participation({ firstMatchday: 8 }, 8, 8)).toBe("scored");
    // Saisonstart auf 9 verschoben: Spieltag 8 läuft dann im Schattenbetrieb.
    expect(participation({ firstMatchday: 8 }, 8, 9)).toBe("shadow");
    expect(participation({ firstMatchday: 8 }, 5, 9)).toBeNull();
    expect(participation({ firstMatchday: 8 }, 9, 9)).toBe("scored");
    expect(participation({ firstMatchday: 12 }, 11, 8)).toBeNull();
  });

  it("Neustart zur Rückrunde: 5 bis 14 zählen nicht mehr, 15 bis 17 zur Probe, ab 18 gewertet", () => {
    const kinds = [5, 14, 15, 17, 18, 34].map((md) =>
      participation({ firstMatchday: 18 }, md, 18),
    );
    expect(kinds).toEqual([null, null, "shadow", "shadow", "scored", "scored"]);
  });
});
