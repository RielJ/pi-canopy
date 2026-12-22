/** A host outlives the server that started it, so fields added to `session.open` stay optional. */
import { expect, it } from "vitest";
import { z } from "zod";
import { HostToServer, ServerToHost } from "../messages";

const { params } = { ...HostToServer, ...ServerToHost }["session.open"];
const base = { sessionKey: "pt_1", requestId: "r1", role: "node", cwd: "/repo" };

it("opens for a server that sends no skill modes", () => {
  expect(params.parse(base).skills).toBeUndefined();
});

it("opens on a host from before skill modes and one-copy deny entries", () => {
  const before = params
    .omit({ skills: true })
    .extend({ deny: z.array(z.object({ name: z.string(), reason: z.string() })).optional() });
  const sent = params.parse({
    ...base,
    deny: [{ name: "guard", reason: "off", only: { kind: "folder", scope: "global" } }],
    skills: { modes: { tdd: "auto" }, otherwise: "manual" },
  });

  const read = before.parse(sent);
  expect(read).not.toHaveProperty("skills");
  expect(read.deny).toEqual([{ name: "guard", reason: "off" }]);
});
