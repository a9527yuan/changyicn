import routerSource from "./router.ts?raw";
import { describe, expect, it } from "vitest";


describe("site-wide no-quota policy", () => {
  it("does not update quota counters or append quota ledger entries", () => {
    expect(routerSource).not.toContain("UPDATE access_codes SET quota_used");
    expect(routerSource).not.toContain("INSERT INTO quota_ledger");
  });

  it("does not expose quota values in session or admin responses", () => {
    expect(routerSource).not.toMatch(/quota(Total|Used|Remaining)/);
    expect(routerSource).not.toContain("bad-quota");
  });

  it("creates and reactivates access codes with frozen zero counters", () => {
    expect(routerSource).toContain("quota_total,quota_used");
    expect(routerSource).toMatch(/VALUES\([^\n]+0,0,'ready'/);
    expect(routerSource).toContain("quota_total=0,quota_used=0");
  });
});




