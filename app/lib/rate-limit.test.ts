import { beforeEach, describe, expect, it, vi } from "vitest";

let answer: { success: boolean; reason?: string };
const keys: string[] = [];
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    static slidingWindow = () => undefined;
    limit = async (key: string) => {
      keys.push(key);
      return answer;
    };
  },
}));
vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.example.org");
vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");

const { isAccountLimited, isRateLimited } = await import("@/lib/rate-limit");

beforeEach(() => {
  answer = { success: true };
  keys.length = 0;
});

const allowed = async (attempts: number, check: () => Promise<boolean>) => {
  let count = 0;
  for (let i = 0; i < attempts; i++) if (!(await check())) count++;
  return count;
};

describe("isRateLimited, wenn Redis nicht rechtzeitig antwortet", () => {
  it("zählt bei Anmeldung und Konto selbst weiter, statt alles durchzulassen", async () => {
    answer = { success: true, reason: "timeout" };
    expect(await allowed(40, () => isRateLimited("1.2.3.4", "auth"))).toBe(10);
    expect(
      await allowed(40, () => isAccountLimited("login", "a@example.org")),
    ).toBe(30);
  });

  it("lässt die übrigen API-Aufrufe durch", async () => {
    answer = { success: true, reason: "timeout" };
    expect(await allowed(500, () => isRateLimited("1.2.3.4"))).toBe(500);
  });

  it("folgt sonst der Antwort von Redis", async () => {
    expect(await allowed(40, () => isRateLimited("5.6.7.8", "auth"))).toBe(40);
    answer = { success: false };
    expect(await isRateLimited("5.6.7.8", "auth")).toBe(true);
  });
});

describe("isAccountLimited", () => {
  it("schickt Redis nie die E-Mail-Adresse, und trennt Anmeldung und Reset", async () => {
    await isAccountLimited("login", "a@example.org");
    await isAccountLimited("reset", "a@example.org");
    expect(keys[0]).toMatch(/^login:[0-9a-f]{64}$/);
    expect(keys[1]).toMatch(/^reset:[0-9a-f]{64}$/);
  });
});
