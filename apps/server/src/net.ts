import { isIP } from "node:net";

/** How many existing rows to remove so `incoming` inserts fit under `limit`. */
export function excessToEvict(currentCount: number, limit: number, incoming = 1): number {
  if (limit <= 0) {
    return Math.max(0, currentCount + incoming);
  }
  return Math.max(0, currentCount + incoming - limit);
}

export function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map((part) => Number(part));
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [a, b] = octets;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    a === 0
  );
}

export function isPrivateIpv6(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower === "::1" || lower === "::") {
    return true;
  }
  if (lower.startsWith("::ffff:")) {
    const tail = lower.slice("::ffff:".length);
    if (isIP(tail) === 4) {
      return isPrivateIpv4(tail);
    }
    const hextets = tail.split(":");
    if (hextets.length === 2) {
      const high = Number.parseInt(hextets[0], 16);
      const low = Number.parseInt(hextets[1], 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        return isPrivateIpv4(
          `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`,
        );
      }
    }
  }
  const [first] = lower.split(":");
  const value = Number.parseInt(first || "0", 16);
  if (!Number.isFinite(value)) {
    return false;
  }
  // fc00::/7 (unique local) and fe80::/10 (link local).
  return (value & 0xfe00) === 0xfc00 || (value & 0xffc0) === 0xfe80;
}

/** True when `address` is a private, loopback, or link-local IP literal. */
export function isPrivateAddress(address: string): boolean {
  const bare = address.startsWith("[") && address.endsWith("]")
    ? address.slice(1, -1)
    : address;
  const family = isIP(bare);
  if (family === 4) {
    return isPrivateIpv4(bare);
  }
  if (family === 6) {
    return isPrivateIpv6(bare);
  }
  return false;
}

/** Rejects a push endpoint whose host resolves (or literally is) internal. */
export function isPrivateEndpointHost(hostname: string): boolean {
  return isPrivateAddress(hostname);
}

/** Decoded byte length of a base64url value, or null when malformed. */
export function base64UrlByteLength(value: string): number | null {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) {
    return null;
  }
  const unpadded = value.replace(/=+$/, "");
  if (unpadded.length % 4 === 1) {
    return null;
  }
  try {
    return Buffer.from(unpadded, "base64url").length;
  } catch {
    return null;
  }
}
