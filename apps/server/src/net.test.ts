import { describe, expect, it } from "vitest";
import {
  base64UrlByteLength,
  excessToEvict,
  isPrivateAddress,
  isPrivateIpv4,
  isPrivateIpv6,
} from "./net";

describe("private address classification", () => {
  it("recognises private, loopback, and link-local IPv4 ranges", () => {
    for (const address of [
      "10.0.0.1",
      "10.255.255.255",
      "127.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.10.20",
      "0.0.0.0",
    ]) {
      expect(isPrivateIpv4(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "172.32.0.1", "172.15.0.1", "1.1.1.1"]) {
      expect(isPrivateIpv4(address), address).toBe(false);
    }
  });

  it("recognises loopback, unique-local, and link-local IPv6", () => {
    for (const address of ["::1", "::", "fc00::1", "fd12:3456::1", "fe80::1"]) {
      expect(isPrivateIpv6(address), address).toBe(true);
    }
    for (const address of ["2001:4860:4860::8888", "2606:4700::1111"]) {
      expect(isPrivateIpv6(address), address).toBe(false);
    }
  });

  it("recognises IPv4-mapped IPv6", () => {
    expect(isPrivateIpv6("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateIpv6("::ffff:7f00:1")).toBe(true);
    expect(isPrivateIpv6("::ffff:8.8.8.8")).toBe(false);
  });

  it("handles bracketed IPv6 literals and rejects hostnames", () => {
    expect(isPrivateAddress("[::1]")).toBe(true);
    expect(isPrivateAddress("[2001:4860:4860::8888]")).toBe(false);
    expect(isPrivateAddress("localhost")).toBe(false);
    expect(isPrivateAddress("push.example.com")).toBe(false);
  });
});

describe("storage quotas", () => {
  it("computes how many rows to evict", () => {
    expect(excessToEvict(3, 5)).toBe(0);
    expect(excessToEvict(5, 5)).toBe(1);
    expect(excessToEvict(7, 5)).toBe(3);
    expect(excessToEvict(5, 5, 0)).toBe(0);
    expect(excessToEvict(0, 0)).toBe(1);
  });
});

describe("base64url validation", () => {
  it("accepts correct push key lengths", () => {
    const p256dh = Buffer.alloc(65, 7).toString("base64url");
    const auth = Buffer.alloc(16, 3).toString("base64url");
    expect(base64UrlByteLength(p256dh)).toBe(65);
    expect(base64UrlByteLength(auth)).toBe(16);
  });

  it("rejects malformed values", () => {
    expect(base64UrlByteLength("!!!!")).toBeNull();
    expect(base64UrlByteLength("a")).toBeNull();
    expect(base64UrlByteLength("")).toBe(0);
  });
});
