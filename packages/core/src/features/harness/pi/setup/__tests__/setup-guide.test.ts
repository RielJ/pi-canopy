/** What pi lets the setup agent propose on its Skills step (PS-2a). */
import { expect, it } from "vitest";
import { CatalogError } from "../../installs/catalogs/upstream";
import { piSetupGuide, type SearchSkills } from "../setup-guide";

const HIT = {
  id: "vercel-labs/agent-skills/web-design",
  name: "web-design",
  source: "vercel-labs/agent-skills",
  skillId: "web-design",
  installs: 1200,
};

const guide = (searchSkills: SearchSkills = async () => [HIT]) =>
  piSetupGuide({ modes: () => ({ tdd: "auto" }), searchSkills });

const search = (searchSkills: SearchSkills) =>
  guide(searchSkills).tools[0]?.execute({
    callId: "c1",
    input: { query: "design" },
    signal: new AbortController().signal,
  });

it("takes a catalog hit as the source of a skill to add", async () => {
  const found = await search(async () => [HIT]);
  expect(found).toEqual({ kind: "ok", text: `${HIT.id} (1200 installs)` });
  expect(guide().check({ step: "pi:skills", field: "add", to: HIT.id })).toEqual({
    ok: true,
    value: { title: "Add a skill", from: "", isList: true },
  });
});

it("names the mode a skill has now", () => {
  const change = { step: "pi:skills", to: "off" };
  expect(guide().check({ ...change, field: "skill:tdd" })).toMatchObject({
    value: { title: "tdd", from: "auto", isList: false },
  });
  expect(guide().check({ ...change, field: "skill:other" })).toMatchObject({
    value: { from: "manual" },
  });
});

it.each([
  { step: "pi:extensions", field: "add", to: "npm:thing" },
  { step: "pi:skills", field: "add", to: "not a source" },
  { step: "pi:skills", field: "skill:", to: "off" },
  { step: "pi:skills", field: "skill:tdd", to: "sometimes" },
])("refuses $step $field $to", (change) => {
  expect(guide().check(change).ok).toBe(false);
});

it("tells the agent when the catalog is down", async () => {
  const found = await search(async () => {
    throw new CatalogError("skills.sh did not answer");
  });
  expect(found).toEqual({ kind: "error", text: "skills.sh did not answer" });
});
