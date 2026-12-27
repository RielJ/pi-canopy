/** A host outlives the server that started it, so fields added to `session.open` stay optional. */
import { expect, it } from "vitest";
import { z } from "zod";
import { HostToServer, NodePolicy, ServerToHost } from "../messages";

const { params } = { ...HostToServer, ...ServerToHost }["session.open"];
const base = { sessionKey: "pt_1", requestId: "r1", role: "node", cwd: "/repo" };

it("opens for a server that sends no skill modes", () => {
  expect(params.parse(base).skills).toBeUndefined();
});

it("opens on a host from before protected paths, and for a server that sends none", () => {
  const policy = { root: "/repo", writes: true };
  expect(params.parse({ ...base, policy }).policy?.protected).toBeUndefined();

  const sent = params.parse({ ...base, policy: { ...policy, protected: ["/data"] } });
  expect(sent.policy?.protected).toEqual(["/data"]);
  const before = params.extend({ policy: NodePolicy.omit({ protected: true }).optional() });
  const read = before.parse(sent);
  expect(read.policy).toMatchObject(policy);
  expect(read.policy).not.toHaveProperty("protected");
});

it("opens on a host from before the node's folders, and for a server that sends none", () => {
  const policy = { root: "/repo", writes: true };
  expect(params.parse({ ...base, policy }).policy?.folders).toBeUndefined();

  const folders = { scratch: { checkout: "/repo", name: "ab12" } };
  const sent = params.parse({ ...base, policy: { ...policy, folders } });
  expect(sent.policy?.folders).toEqual(folders);
  const before = params.extend({ policy: NodePolicy.omit({ folders: true }).optional() });
  const read = before.parse(sent);
  expect(read.policy).toMatchObject(policy);
  expect(read.policy).not.toHaveProperty("folders");
});

it("opens on a host from before the shared folder", () => {
  const policy = { root: "/repo", writes: true };
  const scratch = { checkout: "/repo", name: "ab12" };
  const folders = { scratch, shared: { checkout: "/repo", name: "cd34" } };
  const sent = params.parse({ ...base, policy: { ...policy, folders } });
  expect(sent.policy?.folders).toEqual(folders);
  const { folders: known } = NodePolicy.shape;
  const before = params.extend({
    policy: NodePolicy.extend({ folders: known.unwrap().omit({ shared: true }).optional() }),
  });
  expect(before.parse(sent).policy.folders).toEqual({ scratch });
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
