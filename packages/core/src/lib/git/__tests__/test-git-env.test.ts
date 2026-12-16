import { describe, expect, it } from "vitest";
import { withoutGitVars } from "@/lib/git/test-git-env";

describe("withoutGitVars", () => {
  it("drops a build thread's push block and a hook's repository pointers, and keeps the rest", () => {
    const env = withoutGitVars({
      PATH: "/usr/bin",
      HOME: "/home/sam",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "url./dev/null/pi-canopy-push-blocked/.pushInsteadOf",
      GIT_CONFIG_VALUE_0: "",
      GIT_DIR: "/elsewhere/.git",
      GIT_INDEX_FILE: "/elsewhere/.git/index",
      UNSET: undefined,
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/sam" });
  });
});
