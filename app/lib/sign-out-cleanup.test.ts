import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotKey } from "@/components/arena/live-diff";
import { PUSH_OWNER_KEY } from "@/hooks/usePush";
import { cleanUpDevice } from "@/lib/sign-out-cleanup";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc";
const unsubscribe = vi.fn(async () => true);
const fetchMock = vi.fn(async (..._args: unknown[]) => new Response());
let stored: Record<string, string>;
let cached: string[];

beforeEach(() => {
  unsubscribe.mockClear();
  fetchMock.mockReset().mockResolvedValue(new Response());
  cached = ["fm-v2", "andere"];
  stored = { [snapshotKey("u1", 9)]: "{}", [PUSH_OWNER_KEY]: "u1", theme: "x" };
  // Wie im Browser: Object.keys liefert die Schlüssel, removeItem ist Methode.
  vi.stubGlobal(
    "localStorage",
    Object.defineProperty(stored, "removeItem", {
      value: (key: string) => delete stored[key],
    }),
  );
  vi.stubGlobal("caches", {
    keys: async () => cached,
    delete: async (name: string) => {
      cached = cached.filter((n) => n !== name);
      return true;
    },
  });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () => ({ endpoint: ENDPOINT, unsubscribe }),
        },
      }),
    },
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("cleanUpDevice", () => {
  it("meldet das Gerät ab und löscht Seiten und Live-Stand, sonst nichts", async () => {
    await cleanUpDevice();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/push/subscribe",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ endpoint: ENDPOINT }),
      }),
    );
    expect(Object.keys(stored)).toEqual(["theme"]);
    expect(cached).toEqual(["andere"]);
  });

  it("hält das Abmelden nicht auf, wenn etwas scheitert", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(cleanUpDevice()).resolves.toBeUndefined();
    expect(cached).toEqual(["andere"]);
  });
});
