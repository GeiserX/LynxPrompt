// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS } from "../../packages/core/src";
import { forgetRates, networkOf, takeOne } from "@/server/rate";

const address = (i: number) => ({ address: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` });

describe("the counts of the limits", () => {
  beforeEach(forgetRates);

  it("of accounts and mail addresses stay, however many network addresses come", () => {
    const owner = { owner: "someone@example.com" };
    for (let i = 0; i < LIMITS.mailLinksPerAddress; i++) expect(takeOne("mailLinksPerAddress", owner, 900, 0)).toBeNull();
    for (let i = 0; i < 100_100; i++) takeOne("requestsPerMinute", address(i), 60, 1);
    expect(takeOne("mailLinksPerAddress", owner, 900, 2)).toBe(900);
  });

  it("cost little for a new address, also when there is no room", () => {
    for (let i = 0; i < 100_000; i++) takeOne("requestsPerMinute", address(i), 60, 0);
    const from = performance.now();
    // Looking through all of them each time would be 2,000,000,000 steps
    for (let i = 0; i < 20_000; i++) takeOne("requestsPerMinute", address(100_000 + i), 60, i / 100);
    expect(performance.now() - from).toBeLessThan(2000);
  }, 60_000);

  it("make room for new ones when the old ones are over", () => {
    for (let i = 0; i < 100_000; i++) takeOne("signInsPerMinute", address(i), i < 50_000 ? 60 : 900, 0);
    const kept = address(50_000);
    for (let i = 0; i < LIMITS.signInsPerMinute - 1; i++) takeOne("signInsPerMinute", kept, 900, 1);
    for (let i = 0; i < 40_000; i++) takeOne("signInsPerMinute", address(200_000 + i), 60, 61_000);
    expect(takeOne("signInsPerMinute", kept, 900, 61_001)).not.toBeNull();
  });

  it.each([
    ["192.0.2.1", "192.0.2.1"],
    ["::ffff:192.0.2.1", "192.0.2.1"],
    ["::ffff:c000:201", "192.0.2.1"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::1", "2001:db8:1:2::/64"],
    ["2001:db8:0001:0002:ffff::", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["fe80::1%en0", "fe80:0:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["unknown", "unknown"],
  ])("%s counts as %s", (from, to) => expect(networkOf(from)).toBe(to));

  it("one IPv6 network has one count", () => {
    for (let i = 0; i < LIMITS.cliLoginsPerMinute; i++) expect(takeOne("cliLoginsPerMinute", { address: `2001:db8::${i}` })).toBeNull();
    expect(takeOne("cliLoginsPerMinute", { address: "2001:db8::ffff:1" })).not.toBeNull();
    expect(takeOne("cliLoginsPerMinute", { address: "2001:db8:0:1::1" })).toBeNull();
  });
});
