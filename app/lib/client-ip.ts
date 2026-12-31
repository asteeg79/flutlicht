// Adresse des Besuchers für das Rate-Limit. Vor Vercel steht Cloudflare als Proxy, und Vercel
// setzt x-forwarded-for selbst auf die Gegenstelle der Verbindung: Über flutlicht.a-tec.dev ist
// das eine Cloudflare-Adresse, die sich viele Besucher teilen. Den Besucher nennt dann
// cf-connecting-ip. Den Header kann aber jeder mitschicken, der Vercel direkt anspricht
// (*.vercel.app); er zählt deshalb nur, wenn die Gegenstelle wirklich Cloudflare ist.

/**
 * https://www.cloudflare.com/ips-v4 (Stand 31.12.2026); Vercel nimmt nur IPv4 an.
 * NOSONAR (S1313, feste IP-Adressen): Es sind öffentliche Netze, und fest im Code ist Absicht,
 * denn diese Liste entscheidet, wem der Header geglaubt wird.
 */
const CLOUDFLARE_V4 = [
  "173.245.48.0/20", // NOSONAR
  "103.21.244.0/22", // NOSONAR
  "103.22.200.0/22", // NOSONAR
  "103.31.4.0/22", // NOSONAR
  "141.101.64.0/18", // NOSONAR
  "108.162.192.0/18", // NOSONAR
  "190.93.240.0/20", // NOSONAR
  "188.114.96.0/20", // NOSONAR
  "197.234.240.0/22", // NOSONAR
  "198.41.128.0/17", // NOSONAR
  "162.158.0.0/15", // NOSONAR
  "104.16.0.0/13", // NOSONAR
  "104.24.0.0/14", // NOSONAR
  "172.64.0.0/13", // NOSONAR
  "131.0.72.0/22", // NOSONAR
].map((cidr) => {
  const [base, bits] = cidr.split("/") as [string, string];
  const size = 2 ** (32 - Number(bits));
  return { start: v4ToNumber(base)!, size };
});

function v4ToNumber(ip: string): number | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return null;
  const parts = ip.split(".").map(Number);
  if (parts.some((n) => n > 255)) return null;
  return parts.reduce((sum, n) => sum * 256 + n, 0);
}

function isCloudflare(ip: string): boolean {
  const n = v4ToNumber(ip);
  return (
    n !== null &&
    CLOUDFLARE_V4.some(({ start, size }) => n >= start && n < start + size)
  );
}

/**
 * IPv6 auf das /64-Netz kürzen: Ein Anschluss bekommt mindestens ein ganzes /64 und könnte
 * sonst mit jeder Anfrage eine neue Adresse nehmen. IPv4 bleibt, wie sie ist.
 */
function limitKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.toLowerCase().split("::");
  const left = head.split(":").filter(Boolean);
  const right = (tail ?? "").split(":").filter(Boolean);
  const gap =
    tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...new Array<string>(gap).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

export function clientIp(headers: Headers): string {
  const peer =
    headers.get("x-forwarded-for")?.split(",")[0]!.trim() ||
    headers.get("x-real-ip") ||
    "unknown";
  const visitor = headers.get("cf-connecting-ip")?.trim();
  return limitKey(visitor && isCloudflare(peer) ? visitor : peer);
}
