import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { resetTestDb } from "../test/db.js";
import { closeDb } from "../db/client.js";
import { applySettingUpgrades, getRawSetting, getSettings, updateSetting } from "./settings.js";
import { getSecret, saveAccount } from "./accounts.js";
import { checkText, autoFixText, slugify } from "./text-rules.js";
import { redact } from "./logger.js";

describe("foundation", () => {
  beforeEach(resetTestDb);
  afterAll(closeDb);

  it("loads default settings and persists changes", async () => {
    const s = await getSettings();
    expect(s.gates.publishApproval).toBe(true);
    expect(s.platforms.live.linkedin).toBe(false);
    await updateSetting("budgets", { dailyUsd: 5, monthlyUsd: 50 });
    expect((await getSettings()).budgets.dailyUsd).toBe(5);
  });

  it("moves an old default image model to Nano Banana 3 once, then leaves the owner's choice alone", async () => {
    const s = await getSettings();
    expect(s.models.image.model).toBe("gemini-nano-banana-3");
    await updateSetting("models", { ...s.models, image: { provider: "gemini", model: "gemini-nano-banana-2.1" } });
    expect(await applySettingUpgrades()).toEqual(["image-nano-banana-3"]);
    expect((await getSettings()).models.image.model).toBe("gemini-nano-banana-3");
    expect(await getRawSetting("upgrades")).toEqual(["image-nano-banana-3"]);
    await updateSetting("models", { ...s.models, image: { provider: "gemini", model: "gemini-nano-banana-2.1" } });
    expect(await applySettingUpgrades()).toEqual([]);
    expect((await getSettings()).models.image.model).toBe("gemini-nano-banana-2.1");
  });

  it("leaves a non-default image model alone", async () => {
    const s = await getSettings();
    await updateSetting("models", { ...s.models, image: { provider: "openai", model: "gpt-image-2.5-flare" } });
    await applySettingUpgrades();
    expect((await getSettings()).models.image.model).toBe("gpt-image-2.5-flare");
  });

  it("encrypts account secrets", async () => {
    await saveAccount("anthropic", { secret: { apiKey: "sk-test" } });
    expect((await getSecret("anthropic"))?.apiKey).toBe("sk-test");
  });

  it("text rules", () => {
    expect(checkText("A — B", { bannedPhrases: [] })[0]?.rule).toBe("no_em_dash");
    expect(autoFixText("A — B")).toBe("A, B");
    expect(checkText("this is a game-changer", { bannedPhrases: ["game-changer"] })).toHaveLength(1);
    expect(slugify("How I run 9 AI agents: notes!")).toBe("how-i-run-9-ai-agents-notes");
    expect(redact({ headers: { Authorization: "Bearer x" }, url: "a?access_token=abc" })).toEqual({
      headers: { Authorization: "[redacted]" },
      url: "a?access_token=[redacted]",
    });
  });
});
