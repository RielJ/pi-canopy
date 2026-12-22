import { describe, expect, it } from "vitest";
import { builtInReplacement } from "../built-in";

describe("builtInReplacement", () => {
  it.each([
    "package:user:npm:@juicesharp/rpiv-ask-user-question",
    "package:project:npm:@juicesharp/rpiv-ask-user-question@1.2.0",
  ])("names what runs instead of %s", (id) => {
    expect(builtInReplacement(id)).toMatch(/ask_user/);
  });

  it("leaves every other extension alone", () => {
    expect(builtInReplacement("package:user:npm:@ff-labs/pi-fff")).toBeUndefined();
    expect(builtInReplacement("package:user:npm:@sting8k/pi-vcc")).toBeUndefined();
    expect(builtInReplacement("global:rpiv-ask-user-question")).toBeUndefined();
  });
});
