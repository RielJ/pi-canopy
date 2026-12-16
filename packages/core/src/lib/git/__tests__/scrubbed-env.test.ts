import { describe, expect, it } from "vitest";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

describe("scrubbedEnv", () => {
  it("keeps the variables that pick pnpm's store, so a worktree installs from the user's store", () => {
    const env = scrubbedEnv({
      HOME: "/home/u",
      XDG_DATA_HOME: "/home/u/.config/local/share",
      XDG_CONFIG_HOME: "/home/u/.config",
      XDG_CACHE_HOME: "/home/u/.cache",
      XDG_STATE_HOME: "/home/u/.local/state",
      PNPM_HOME: "/home/u/.pnpm",
    });
    expect(env).toMatchObject({
      XDG_DATA_HOME: "/home/u/.config/local/share",
      XDG_CONFIG_HOME: "/home/u/.config",
      XDG_CACHE_HOME: "/home/u/.cache",
      XDG_STATE_HOME: "/home/u/.local/state",
      PNPM_HOME: "/home/u/.pnpm",
    });
  });

  it("drops secrets and variables off the allowlist", () => {
    const env = scrubbedEnv({ PATH: "/bin", GITHUB_TOKEN: "t", OPENAI_API_KEY: "k", FOO: "x" });
    expect(env.PATH).toBe("/bin");
    expect(env).not.toHaveProperty("GITHUB_TOKEN");
    expect(env).not.toHaveProperty("OPENAI_API_KEY");
    expect(env).not.toHaveProperty("FOO");
  });

  it("forces git off the user's global config", () => {
    expect(scrubbedEnv({ GIT_CONFIG_GLOBAL: "/home/u/.gitconfig" }).GIT_CONFIG_GLOBAL).toBe(
      "/dev/null",
    );
  });
});
