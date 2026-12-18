import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "../db/client.js";
import { resetTestDb } from "../test/db.js";
import { saveAccount } from "./accounts.js";
import { clearWebsiteCache, setWebsiteFetch, websiteReport } from "./website.js";

beforeEach(async () => {
  await resetTestDb();
  clearWebsiteCache();
  setWebsiteFetch(async () => new Response("{}", { status: 500 }));
});
afterAll(async () => {
  setWebsiteFetch();
  await closeDb();
});

describe("website report cache", () => {
  it("notices a login saved outside the app without waiting for the cache to run out", async () => {
    const before = await websiteReport(28, new Map());
    expect(before.sources.search_console.connected).toBe(false);
    // As an import script in another process does: straight into the database, no clearWebsiteCache().
    await saveAccount("cloudflare", { secret: { apiToken: "t" }, meta: { zoneId: "z" } });
    const after = await websiteReport(28, new Map());
    expect(after.sources.cloudflare.connected).toBe(true);
    expect(await websiteReport(28, new Map())).toBe(after);
  });
});
