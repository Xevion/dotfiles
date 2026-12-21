import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
  firefoxProfileDirs,
  firefoxUserAgent,
  extraRows,
  parseCredits,
  parseResetGrants,
  readFirefoxCookies,
  relativeProse,
} from "../src/claude-usage/web.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "claude-usage-web-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function cookieDb(profile: string, rows: [host: string, name: string, value: string, expiry: number][]) {
  mkdirSync(profile, { recursive: true });
  const db = new Database(join(profile, "cookies.sqlite"));
  db.run("create table moz_cookies (host text, name text, value text, expiry integer)");
  for (const r of rows) db.run("insert into moz_cookies values (?, ?, ?, ?)", r);
  db.close();
}

describe("readFirefoxCookies", () => {
  test("returns live claude.ai cookies only", () => {
    const profile = join(dir, "p");
    cookieDb(profile, [
      [".claude.ai", "sessionKey", "sk", 2000],
      ["claude.ai", "lastActiveOrg", "org-1", 2000],
      [".claude.ai", "stale", "x", 500],
      [".notclaude.ai", "sessionKey", "other", 2000],
      [".example.com", "sessionKey", "other", 2000],
    ]);
    const jar = readFirefoxCookies(profile, 1000);
    expect([...jar.entries()].sort()).toEqual([["lastActiveOrg", "org-1"], ["sessionKey", "sk"]]);
  });

  test("a profile without a cookie store yields nothing", () => {
    expect(readFirefoxCookies(join(dir, "none"), 1000).size).toBe(0);
  });
});

describe("firefoxProfileDirs", () => {
  test("resolves relative and absolute paths from profiles.ini", () => {
    writeFileSync(
      join(dir, "profiles.ini"),
      "[Profile0]\nName=a\nIsRelative=1\nPath=abc.default\n\n[Profile1]\nName=b\nIsRelative=0\nPath=/opt/prof\n\n[General]\nVersion=2\n",
    );
    expect(firefoxProfileDirs(dir)).toEqual([join(dir, "abc.default"), "/opt/prof"]);
  });
});

describe("firefoxUserAgent", () => {
  test("builds the UA from the profile's last-run version", () => {
    const profile = join(dir, "p");
    mkdirSync(profile);
    writeFileSync(join(profile, "compatibility.ini"), "[Compatibility]\nLastVersion=163.0_20261201/20261201\nLastOSABI=Linux_x86_64-gcc3\n");
    expect(firefoxUserAgent(profile)).toBe("Mozilla/5.0 (X11; Linux x86_64; rv:163.0) Gecko/20100101 Firefox/163.0");
  });

  test("is null when the version is unknown", () => {
    expect(firefoxUserAgent(join(dir, "none"))).toBeNull();
  });
});

const WEB_RESPONSE = {
  seven_day: { utilization: 12, resets_at: "2026-12-28T16:00:00+00:00", limit_dollars: null, used_dollars: null },
  maple_sundial: {
    utilization: 7.5,
    resets_at: "2026-12-28T16:00:00+00:00",
    limit_dollars: 500,
    used_dollars: 37.5,
    remaining_dollars: 462.5,
    ends_at: "2027-01-09T07:59:59+00:00",
    total_used_dollars: 122.25,
    total_limit_dollars: 3500,
  },
  cedar_ember: {
    grants: [
      { id: "launch-2610-fable", resets_total: 1, resets_left: 1, ends_at: "2027-03-09T07:59:00+00:00", usable_now: true, clears: ["seven_day_overage_included"] },
      { id: "launch-2610-fable-6mo", resets_total: 1, resets_left: 0, ends_at: "2027-03-09T07:59:00+00:00", usable_now: false, clears: ["seven_day_overage_included"] },
      { id: "launch-2610-fable-12mo", resets_total: 1, resets_left: 1, ends_at: "2027-02-01T07:59:00+00:00", usable_now: true, clears: ["seven_day_overage_included"] },
      "garbage",
    ],
  },
};

describe("parseCredits", () => {
  test("finds dollar-denominated windows and names the known one", () => {
    expect(parseCredits(WEB_RESPONSE)).toEqual([
      {
        key: "maple_sundial",
        label: "Duet credit",
        usedDollars: 37.5,
        limitDollars: 500,
        resetsAt: Date.parse("2026-12-28T16:00:00+00:00"),
        endsAt: Date.parse("2027-01-09T07:59:59+00:00"),
      },
    ]);
  });

  test("an unknown codename still shows up, under a readable label", () => {
    const [credit] = parseCredits({ walnut_gate: { limit_dollars: 100, used_dollars: 1, resets_at: null, ends_at: null } });
    expect(credit).toMatchObject({ label: "Walnut Gate", usedDollars: 1, limitDollars: 100, resetsAt: null, endsAt: null });
  });

  test("windows without a dollar limit are not credits", () => {
    expect(parseCredits({ seven_day: { limit_dollars: null, used_dollars: null } })).toEqual([]);
  });
});

describe("parseResetGrants", () => {
  test("sums what is left and reports the soonest expiry among live grants", () => {
    expect(parseResetGrants(WEB_RESPONSE)).toEqual({
      left: 2,
      total: 3,
      usableNow: true,
      fableOnly: true,
      nextExpiry: Date.parse("2027-02-01T07:59:00+00:00"),
    });
  });

  test("a grant for anything but Fable makes the set a general one", () => {
    const grants = [{ id: "duet-preview", resets_total: 1, resets_left: 1, ends_at: null, usable_now: true }];
    expect(parseResetGrants({ cedar_ember: { grants } })?.fableOnly).toBe(false);
  });

  test("is null when the response carries no grant list", () => {
    expect(parseResetGrants({ cedar_ember: null })).toBeNull();
    expect(parseResetGrants({})).toBeNull();
  });
});

describe("relativeProse", () => {
  const now = new Date(2026, 11, 21, 10, 30);
  const at = (month: number, day: number, hour = 12) => new Date(2026 + (month < 11 ? 1 : 0), month, day, hour);

  test.each([
    [at(11, 21, 23), "today"],
    [at(11, 22), "tomorrow"],
    [at(11, 25), "in 4 days"],
    [at(11, 29), "next week"],
    [at(0, 8), "in 2 weeks"],
    [at(2, 8), "in 11 weeks"],
    [at(11, 20), "ended"],
  ])("%p reads as %p", (target, expected) => {
    expect(relativeProse(target, now)).toBe(expected);
  });

  test("an hour past midnight still counts as the previous day", () => {
    expect(relativeProse(new Date(2026, 11, 22, 1, 59), now)).toBe("today");
  });
});

describe("extraRows", () => {
  const now = new Date(2026, 11, 21, 10, 30);
  const credit = {
    key: "maple_sundial",
    label: "Duet credit",
    usedDollars: 37.5,
    limitDollars: 500,
    resetsAt: new Date(2026, 11, 28, 10).getTime(),
    endsAt: new Date(2027, 0, 9, 1, 59).getTime(),
  };
  const grants = { left: 2, total: 3, usableNow: true, fableOnly: true, nextExpiry: new Date(2027, 2, 9, 1, 59).getTime() };

  test("a credit shows this week's spend and when the promotion ends", () => {
    expect(extraRows([credit], null, now)).toEqual([
      { label: "Duet credit", value: "$37.50 of $500 this week", percent: 7.5, context: "ends Jan 8, in 2 weeks" },
    ]);
  });

  test("whole dollar amounts drop the cents", () => {
    expect(extraRows([{ ...credit, usedDollars: 0, endsAt: null }], null, now)[0]).toMatchObject({
      value: "$0 of $500 this week",
      context: "",
    });
  });

  test("resets show what is left and the soonest expiry", () => {
    expect(extraRows([], grants, now)).toEqual([
      { label: "Fable resets", value: "2 left", percent: null, context: "expire Mar 8, in 11 weeks" },
    ]);
  });

  test("a spent inventory says so, and a general grant set is not called Fable", () => {
    expect(extraRows([], { ...grants, left: 0, fableOnly: false, nextExpiry: null }, now)).toEqual([
      { label: "Limit resets", value: "none left", percent: null, context: "" },
    ]);
  });
});
