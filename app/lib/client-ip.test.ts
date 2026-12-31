import { describe, expect, it } from "vitest";
import { clientIp } from "@/lib/client-ip";

const ip = (headers: Record<string, string>) => clientIp(new Headers(headers));
const CLOUDFLARE = "172.70.1.2";

describe("clientIp (Schlüssel des Rate-Limits)", () => {
  it("nimmt hinter Cloudflare die Adresse des Besuchers", () => {
    const a = ip({
      "x-forwarded-for": CLOUDFLARE,
      "cf-connecting-ip": "203.0.113.7",
    });
    const b = ip({
      "x-forwarded-for": CLOUDFLARE,
      "cf-connecting-ip": "203.0.113.8",
    });
    expect(a).toBe("203.0.113.7");
    expect(b).not.toBe(a);
  });

  it("glaubt cf-connecting-ip nicht, wenn die Verbindung nicht von Cloudflare kommt", () => {
    expect(
      ip({
        "x-forwarded-for": "198.51.100.4",
        "cf-connecting-ip": "203.0.113.7",
      }),
    ).toBe("198.51.100.4");
  });

  it.each([
    ["104.15.255.255", false],
    ["104.16.0.0", true],
    ["104.27.255.255", true],
    ["104.28.0.0", false],
    ["131.0.75.255", true],
    ["131.0.76.0", false],
    ["999.16.0.1", false],
    ["kaputt", false],
  ])("Grenzen der Cloudflare-Netze: %s → %s", (peer, trusted) => {
    expect(
      ip({ "x-forwarded-for": peer, "cf-connecting-ip": "203.0.113.7" }),
    ).toBe(trusted ? "203.0.113.7" : peer);
  });

  it("fasst IPv6 je /64 zusammen, damit niemand die Adresse durchwechselt", () => {
    const v6 = (addr: string) =>
      ip({ "x-forwarded-for": CLOUDFLARE, "cf-connecting-ip": addr });
    expect(v6("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
    expect(v6("2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee")).toBe(
      "2001:db8:1:2::/64",
    );
    expect(v6("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(v6("2001:db8:1:3::1")).not.toBe(v6("2001:db8:1:2::1"));
  });

  it("ohne Cloudflare wie bisher: x-forwarded-for, dann x-real-ip, dann unknown", () => {
    expect(ip({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" })).toBe(
      "198.51.100.4",
    );
    expect(ip({ "x-real-ip": "198.51.100.5" })).toBe("198.51.100.5");
    expect(ip({})).toBe("unknown");
  });
});
