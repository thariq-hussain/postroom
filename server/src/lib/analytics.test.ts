import { describe, expect, it } from "vitest";
import { pickProperty } from "./analytics.js";

const props = [
  { id: "111111", name: "example.com", account: "Alex" },
  { id: "222222", name: "Other site", account: "Alex" },
];

describe("pickProperty", () => {
  it("uses the saved id, with or without the properties/ prefix", () => {
    expect(pickProperty("222222", props)?.name).toBe("Other site");
    expect(pickProperty("properties/111111", props)?.id).toBe("111111");
  });
  it("accepts a saved numeric id it can't list", () => {
    expect(pickProperty("333333", [])).toEqual({ id: "333333", name: "", account: "" });
  });
  it("picks the only property, and none when there are several", () => {
    expect(pickProperty("", [props[0]!])?.id).toBe("111111");
    expect(pickProperty("", props)).toBeUndefined();
    expect(pickProperty("not-a-number", [])).toBeUndefined();
  });
});
