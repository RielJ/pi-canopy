import { describe, expect, it, vi } from "vitest";
import { memoryTreeStore } from "@/features/engine/ports/testing/memory-ports";
import {
  createDriverMailbox,
  PiDriverMailDocs,
  queueDriverMail,
  type SendDriverMail,
} from "./driver-mail";

function mail(text: string, at: number) {
  return { driverId: "77", fromId: "pt_h", fromTitle: "Search", text, at };
}

async function queued(store: ReturnType<typeof memoryTreeStore>): Promise<string[]> {
  return (await store.list(PiDriverMailDocs, "driver-mail")).map((entry) => entry.key);
}

describe("createDriverMailbox", () => {
  it("hands queued mail to the driver oldest first, then removes it", async () => {
    const store = memoryTreeStore();
    await store.transact(async (tx) => {
      await queueDriverMail(tx, "b", mail("second", 2));
      await queueDriverMail(tx, "a", mail("first", 1));
    });
    const send = vi.fn<SendDriverMail>(async () => "delivered");
    const box = createDriverMailbox({ store, send, onError: () => {} });

    box.start();
    await box.idle();

    expect(send.mock.calls.map(([sent]) => [sent.text, sent.requestId])).toEqual([
      ["first", "pi-head-mail:a"],
      ["second", "pi-head-mail:b"],
    ]);
    expect(await queued(store)).toEqual([]);
    box.stop();
  });

  it("drops mail whose driver is gone", async () => {
    const store = memoryTreeStore();
    await store.transact((tx) => queueDriverMail(tx, "a", mail("hi", 1)));
    const box = createDriverMailbox({ store, send: async () => "gone", onError: () => {} });

    box.start();
    await box.idle();

    expect(await queued(store)).toEqual([]);
    box.stop();
  });

  it("keeps mail the driver refused and sends it on the next pass", async () => {
    vi.useFakeTimers();
    try {
      const store = memoryTreeStore();
      await store.transact((tx) => queueDriverMail(tx, "a", mail("hi", 1)));
      const send = vi
        .fn<SendDriverMail>()
        .mockRejectedValueOnce(new Error("not ready"))
        .mockResolvedValue("delivered");
      const onError = vi.fn<(error: unknown, entryId: string) => void>();
      const box = createDriverMailbox({ store, send, onError, retryMs: 1_000 });

      box.start();
      await box.idle();
      expect(onError).toHaveBeenCalledWith(expect.any(Error), "a");
      expect(await queued(store)).toEqual(["a"]);

      await vi.advanceTimersByTimeAsync(1_000);
      await box.idle();
      expect(send).toHaveBeenCalledTimes(2);
      expect(await queued(store)).toEqual([]);
      box.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends mail queued while a pass runs", async () => {
    const store = memoryTreeStore();
    await store.transact((tx) => queueDriverMail(tx, "a", mail("first", 1)));
    const box = createDriverMailbox({
      store,
      send: async (sent) => {
        if (sent.text === "first") {
          await store.transact((tx) => queueDriverMail(tx, "b", mail("second", 2)));
          box.poke();
        }
        return "delivered";
      },
      onError: () => {},
    });

    box.start();
    await box.idle();

    expect(await queued(store)).toEqual([]);
    box.stop();
  });
});
