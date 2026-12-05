import type { Plan } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { attachedShasOf, referencedAttachmentShas } from "./attached-blob-shas";

const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);

type Attached = NonNullable<ThreadDoc["attached"]>;
const ref = (sha: string): Attached[number] => ({ path: "f.ts", from: 1, to: 2, lines: 2, sha });

describe("referencedAttachmentShas (NC6)", () => {
  it("reads an old row without the field as no shas", () => {
    expect(attachedShasOf({})).toEqual([]);
    expect(referencedAttachmentShas({ threads: [{ doc: {} }, { doc: {} }] })).toEqual(new Set());
  });

  it("returns each sha once across threads, deleted ones included", () => {
    const shas = referencedAttachmentShas({
      threads: [
        { doc: { attached: [ref(A), ref(B)] } },
        { doc: { attached: [ref(B)] } },
        { doc: {} },
      ],
    });
    expect(shas).toEqual(new Set([A, B]));
  });

  it("also keeps the shas of plans that have not launched", () => {
    const plans: Pick<Plan, "branches">[] = [
      {
        branches: [
          { key: "b1", title: "t", brief: "b", mode: "discuss", dependsOn: [], tags: [] },
          {
            key: "b2",
            title: "t",
            brief: "b",
            mode: "discuss",
            dependsOn: [],
            tags: [],
            attached: [ref(C)],
          },
        ],
      },
    ];
    expect(referencedAttachmentShas({ threads: [{ doc: { attached: [ref(A)] } }], plans })).toEqual(
      new Set([A, C]),
    );
  });
});
