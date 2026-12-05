import { describe, expect, it } from "vitest";
import { createTailscalePublisher, tailnetHostOf, type TailscaleRun } from "./tailscale-publisher";

const HOST = "box.tail1234.ts.net";

function recorder(status: unknown = { Web: {} }): { run: TailscaleRun; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    run: async (args) => {
      calls.push(args.join(" "));
      return args.includes("status") ? JSON.stringify(status) : "";
    },
  };
}

describe("createTailscalePublisher", () => {
  it("publishes a port to its own loopback proxy and turns it off again", async () => {
    const { run, calls } = recorder();
    const publisher = createTailscalePublisher({ host: HOST, run });
    expect(await publisher.publish(7431)).toBe(`https://${HOST}:7431/`);
    await publisher.unpublish(7431);
    expect(calls).toEqual([
      "serve --bg --https=7431 http://127.0.0.1:7431",
      "serve --https=7431 off",
    ]);
  });

  it("reports the CLI's first stderr line when publishing fails", async () => {
    const publisher = createTailscalePublisher({
      host: HOST,
      run: async () => {
        throw Object.assign(new Error("Command failed"), {
          stderr: "serve config denied\nmore detail\n",
        });
      },
    });
    await expect(publisher.publish(7431)).rejects.toThrow(
      "tailscale serve failed: serve config denied",
    );
  });

  it("clears only the entries it would have written, in the range, on this host", async () => {
    const proxy = (port: number) => ({ Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } });
    const { run, calls } = recorder({
      Web: {
        [`${HOST}:443`]: proxy(7420),
        [`${HOST}:7431`]: proxy(7431),
        [`${HOST}:7432`]: proxy(3000),
        [`${HOST}:7433`]: { Handlers: { "/": proxy(7433).Handlers["/"], "/api": {} } },
        [`${HOST}:7434`]: proxy(7434),
        [`other.tail1234.ts.net:7435`]: proxy(7435),
        [`${HOST}:7440`]: proxy(7440),
      },
    });
    const publisher = createTailscalePublisher({ host: HOST, run });
    expect(await publisher.cleanup({ from: 7431, to: 7438 })).toEqual([7431, 7434]);
    expect(calls).toEqual([
      "serve status --json",
      "serve --https=7431 off",
      "serve --https=7434 off",
    ]);
  });

  it("handles a Serve config with no web entries", async () => {
    const { run } = recorder({ TCP: {} });
    const publisher = createTailscalePublisher({ host: HOST, run });
    expect(await publisher.cleanup({ from: 7431, to: 7438 })).toEqual([]);
  });
});

describe("tailnetHostOf", () => {
  it("takes the host of a ts.net public URL only", () => {
    expect(tailnetHostOf(`https://${HOST}`)).toBe(HOST);
    expect(tailnetHostOf("https://canopy.example.com")).toBeNull();
    expect(tailnetHostOf(null)).toBeNull();
  });
});
