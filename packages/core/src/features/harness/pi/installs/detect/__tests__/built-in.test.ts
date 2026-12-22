import { describe, expect, it } from "vitest";
import { builtInReplacement } from "../built-in";

describe("builtInReplacement", () => {
  it("names what runs instead of a ported package, with or without a version", () => {
    expect(builtInReplacement("package:user:npm:@tomooshi/caveman-milk-pi")).toMatch(/caveman/);
    expect(builtInReplacement("package:project:npm:@sting8k/pi-vcc@0.11.2")).toMatch(/recall/);
    expect(builtInReplacement("package:user:npm:@juicesharp/rpiv-ask-user-question")).toMatch(
      /ask_user/,
    );
  });

  it("leaves every other extension alone", () => {
    expect(builtInReplacement("package:user:npm:@ff-labs/pi-fff")).toBeUndefined();
    expect(builtInReplacement("global:caveman-milk-pi")).toBeUndefined();
    expect(builtInReplacement("package:user:../contribs/pi-vcc")).toBeUndefined();
  });
});
