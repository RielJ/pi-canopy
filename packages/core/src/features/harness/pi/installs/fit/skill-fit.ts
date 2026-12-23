/**
 * Whether a skill's instructions depend on a tool the session will not have (sessions spec EX-3,
 * check 4). Only tools of extensions that are proposed off count: any other word in a skill might
 * be a tool, a file or a field, and guessing would switch off good skills.
 */
import type { Fit } from "./extension-fit";

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The tools the skill's `allowed-tools` header names. */
function allowedTools(text: string): readonly string[] {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const list = /^allowed-tools:[ \t]*(.*(?:\r?\n[ \t]+.*|\r?\n- .*)*)/m.exec(header)?.[1] ?? "";
  return list.split(/[\s,[\]"']+/).filter((name) => name !== "" && name !== "-");
}

export function skillFit({
  text,
  missingTools,
}: {
  /** The whole `SKILL.md`. */
  readonly text: string;
  /** Tool name to the extension that has it. */
  readonly missingTools: ReadonlyMap<string, string>;
}): Fit {
  const allowed = new Set(allowedTools(text));
  let mentioned: Fit | undefined;
  for (const [tool, extension] of missingTools) {
    const calls = new RegExp(`(?<![\\w.-])${escaped(tool)}\\(`).test(text);
    if (allowed.has(tool) || calls) {
      return {
        verdict: "off",
        check: "missing-tool",
        reason: `Uses ${tool} from ${extension}, which does not fit canopy`,
      };
    }
    if (text.includes(`\`${tool}\``)) {
      mentioned ??= {
        verdict: "unsure",
        reason: `Mentions ${tool} from ${extension}, which does not fit canopy`,
      };
    }
  }
  return mentioned ?? { verdict: "fits" };
}
