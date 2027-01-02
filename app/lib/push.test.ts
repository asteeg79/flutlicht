import { beforeEach, describe, expect, it, vi } from "vitest";

const sendNotification = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("web-push", () => ({
  default: { setVapidDetails: () => undefined, sendNotification },
}));
beforeEach(() => {
  sendNotification.mockClear();
  vi.stubEnv("VAPID_PUBLIC_KEY", "p");
  vi.stubEnv("VAPID_PRIVATE_KEY", "s");
});

const { sendPush } = await import("@/lib/push");
const { isPushEndpoint, PushDeviceInput } = await import("@/lib/push-endpoint");

const FCM = "https://fcm.googleapis.com/fcm/send/abc:def";
const keys = { p256dh: "p".repeat(87), auth: "a".repeat(22) };

describe("isPushEndpoint", () => {
  it.each([
    FCM,
    "https://jmt17.google.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
  ])("kennt die Push-Dienste der Browser: %s", (endpoint) => {
    expect(isPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "https://example.org/hook",
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/x",
    "https://fcm.googleapis.com.example.org/x",
    "https://evilpush.apple.com.example.org/x",
    "https://notpush.apple.com/x",
    "https://fcm.googleapis.com@example.org/x",
    "https://127.0.0.1/x",
    // Für url.parse in web-push endet der Host vor diesen Zeichen.
    "https://127.0.0.1;.fcm.googleapis.com/x",
    "https://127.0.0.1%3b.fcm.googleapis.com/x",
    "https://example.org'.push.apple.com/x",
    "https://example.org{.push.apple.com/x",
    "https://example.org`.push.apple.com/x",
    "https://example.org@fcm.googleapis.com/x",
    "kein-link",
  ])("lehnt alles andere ab: %s", (endpoint) => {
    expect(isPushEndpoint(endpoint)).toBe(false);
  });
});

describe("PushDeviceInput", () => {
  it("nimmt an, was Browser liefern", () => {
    const device = { endpoint: FCM, expirationTime: null, keys };
    expect(PushDeviceInput.parse(device)).toEqual(device);
  });

  it.each([
    { endpoint: `${FCM}${"x".repeat(2048)}`, keys },
    { endpoint: FCM, keys: { ...keys, p256dh: "p".repeat(201) } },
    { endpoint: FCM, keys: { ...keys, auth: "a".repeat(201) } },
  ])("begrenzt die Längen", (device) => {
    expect(PushDeviceInput.safeParse(device).success).toBe(false);
  });
});

describe("sendPush", () => {
  const payload = { title: "t", body: "b" };

  it("sendet mit Zeitgrenze", async () => {
    expect(await sendPush({ endpoint: FCM, keys }, payload)).toBe("sent");
    expect(sendNotification).toHaveBeenCalledWith(
      { endpoint: FCM, keys },
      JSON.stringify(payload),
      { timeout: 10_000 },
    );
  });

  it("ruft einen früher gespeicherten fremden endpoint nicht mehr auf", async () => {
    const target = { endpoint: "https://example.org/hook", keys };
    expect(await sendPush(target, payload)).toBe("failed");
    expect(sendNotification).not.toHaveBeenCalled();
  });
});
