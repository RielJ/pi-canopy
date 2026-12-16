import { describe, expect, it } from "vitest";
import { parseThreadLinkShortId, shortIds } from "../short-id";

describe("shortIds", () => {
  it("uses the minimum length when that is unique", () => {
    expect(shortIds(["84a3f0c1", "19bb2e77"])).toEqual(
      new Map([
        ["84a3f0c1", "84a3"],
        ["19bb2e77", "19bb"],
      ]),
    );
  });

  it("extends a prefix until no other id shares it", () => {
    const result = shortIds(["84a3f0c1", "84a3f9d2", "84b10000"]);
    expect(result.get("84a3f0c1")).toBe("84a3f0");
    expect(result.get("84a3f9d2")).toBe("84a3f9");
    expect(result.get("84b10000")).toBe("84b1");
  });

  it("keeps an id shorter than the minimum whole", () => {
    expect(shortIds(["30", "301234"]).get("30")).toBe("30");
  });

  it("uses the whole id when it is a prefix of another id", () => {
    const result = shortIds(["abcdef", "abcdefgh"]);
    expect(result.get("abcdef")).toBe("abcdef");
    expect(result.get("abcdefgh")).toBe("abcdefg");
  });

  it("returns an empty map for no ids", () => {
    expect(shortIds([]).size).toBe(0);
  });

  it("gives every id a distinct short id", () => {
    const ids = Array.from({ length: 500 }, (_, i) => (i * 7919).toString(16).padStart(8, "0"));
    const result = shortIds(ids);
    expect(new Set(result.values()).size).toBe(ids.length);
    for (const [id, short] of result) expect(id.startsWith(short)).toBe(true);
  });
});

describe("parseThreadLinkShortId", () => {
  it("reads the short id from a thread: link", () => {
    expect(parseThreadLinkShortId("thread:84a3")).toBe("84a3");
  });

  it.each(["thread:", "thread:84 a3", "https://x/thread:84a3", "/r/1/t/2", "thread:a/b"])(
    "rejects %j",
    (href) => {
      expect(parseThreadLinkShortId(href)).toBeNull();
    },
  );
});
