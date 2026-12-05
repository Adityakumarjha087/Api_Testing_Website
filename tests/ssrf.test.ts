// Tests for SSRF URL validation and address classification.
import { describe, expect, it } from "vitest";
import { RequestError } from "@/lib/errors";
import { allowPrivateDefault, assertUrlAllowed, classifyAddress } from "@/lib/ssrf";

describe("classifyAddress", () => {
  it.each([
    ["8.8.8.8", "public"],
    ["93.184.216.34", "public"],
    ["172.32.0.1", "public"],
    ["2606:4700:4700::1111", "public"],
    ["127.0.0.1", "private"],
    ["10.1.2.3", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["100.64.0.1", "private"],
    ["::1", "private"],
    ["fd12:3456::1", "private"],
    ["::ffff:127.0.0.1", "private"],
    ["::ffff:7f00:1", "private"],
    ["[::1]", "private"],
    ["169.254.169.254", "forbidden"],
    ["0.0.0.0", "forbidden"],
    ["224.0.0.1", "forbidden"],
    ["255.255.255.255", "forbidden"],
    ["::", "forbidden"],
    ["fe80::1", "forbidden"],
    ["ff02::1", "forbidden"],
    ["::ffff:a9fe:a9fe", "forbidden"],
    ["not-an-ip", "forbidden"],
  ])("%s is %s", (ip, expected) => {
    expect(classifyAddress(ip)).toBe(expected);
  });
});

describe("assertUrlAllowed", () => {
  const lookup = (addresses: string[]) => async () => addresses;

  it("allows public hosts", async () => {
    await expect(
      assertUrlAllowed(new URL("https://example.com"), { allowPrivate: false, lookup: lookup(["93.184.216.34"]) }),
    ).resolves.toBeUndefined();
  });

  it("rejects non-http protocols", async () => {
    await expect(assertUrlAllowed(new URL("file:///etc/passwd"), { allowPrivate: true })).rejects.toMatchObject({
      code: "INVALID_URL",
    });
  });

  it("blocks localhost when private access is off, without a DNS lookup", async () => {
    const neverCalled = async () => {
      throw new Error("lookup should not run");
    };
    await expect(
      assertUrlAllowed(new URL("http://localhost:3000"), { allowPrivate: false, lookup: neverCalled }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
    await expect(
      assertUrlAllowed(new URL("http://api.localhost"), { allowPrivate: false, lookup: neverCalled }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("allows localhost when private access is on", async () => {
    await expect(assertUrlAllowed(new URL("http://localhost:3000"), { allowPrivate: true })).resolves.toBeUndefined();
    await expect(assertUrlAllowed(new URL("http://[::1]:8080"), { allowPrivate: true })).resolves.toBeUndefined();
  });

  it("always blocks the cloud metadata address, even with private access on", async () => {
    await expect(
      assertUrlAllowed(new URL("http://169.254.169.254/latest/meta-data"), { allowPrivate: true }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("blocks obfuscated loopback literals (URL parser normalises them)", async () => {
    for (const url of ["http://2130706433/", "http://0x7f.0.0.1/", "http://127.1/"]) {
      await expect(assertUrlAllowed(new URL(url), { allowPrivate: false })).rejects.toMatchObject({ code: "BLOCKED" });
    }
  });

  it("blocks a public-looking hostname that resolves to a private address", async () => {
    await expect(
      assertUrlAllowed(new URL("https://evil.example"), { allowPrivate: false, lookup: lookup(["10.0.0.5"]) }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("blocks when any resolved address is unsafe", async () => {
    await expect(
      assertUrlAllowed(new URL("https://mixed.example"), {
        allowPrivate: true,
        lookup: lookup(["93.184.216.34", "169.254.169.254"]),
      }),
    ).rejects.toMatchObject({ code: "BLOCKED" });
  });

  it("reports DNS failures as a network error", async () => {
    const failing = async () => {
      throw new Error("ENOTFOUND");
    };
    const promise = assertUrlAllowed(new URL("https://nope.invalid"), { allowPrivate: true, lookup: failing });
    await expect(promise).rejects.toBeInstanceOf(RequestError);
    await expect(promise).rejects.toMatchObject({ code: "NETWORK" });
  });
});

describe("allowPrivateDefault", () => {
  it("is on in development and off in production", () => {
    expect(allowPrivateDefault({ NODE_ENV: "development" })).toBe(true);
    expect(allowPrivateDefault({ NODE_ENV: "production" })).toBe(false);
  });
  it("honours the explicit flag either way", () => {
    expect(allowPrivateDefault({ NODE_ENV: "production", ALLOW_PRIVATE_NETWORK: "true" })).toBe(true);
    expect(allowPrivateDefault({ NODE_ENV: "development", ALLOW_PRIVATE_NETWORK: "false" })).toBe(false);
  });
});
