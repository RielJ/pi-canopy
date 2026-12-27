/**
 * Times switches between sessions, agents and shells in a phone-sized page. Run by switch-bench.sh.
 *
 *   bun switch-bench.ts <browser CDP url> <origin> <repo> <results.json>
 *     [--runs N] [--cache cold|warm] [--settle MS] [--trace] [--frames] [--profile] [--debugger]
 *
 * A time runs from the finger touching the row (it stays down `HOLD_MS`) to the first frame after
 * the newest text of the target is inside the viewport and not hidden.
 *
 * Each run loads the session list again and taps through, back to the list after each:
 * - `session first`: the first session this page opens
 * - `session next`: another one, not opened before
 * - `session back`: the first one again
 * - `agent`: to a tree's working agent with the switcher row, from its head or its waiting sibling,
 *   whichever is next to it (siblings sort by a random id)
 * - `agent back`: to that agent again, after a step to its neighbour
 * - `shell first`, `shell back`: a running shell with 2,000 lines of history, twice
 *
 * The latency comes from a proxy in this process: Chrome's own network emulation slows a WebSocket's
 * bytes but not its round trips. Opening a connection costs nothing extra, so TLS is not counted.
 *
 * `--cache cold` clears the HTTP cache before each run, as after an update. `--settle` is how long
 * the reader looks at the list before a tap. `--profile` writes a CPU profile of each switch of the
 * last run beside the results; it slows that run down. `--frames` prints where the transcript stood
 * after each frame of a switch, which slows it a little too.
 *
 * A call the browser leaves unanswered for `STUCK_MS` ends the run and says whether the page still
 * runs code. With `--debugger` it also prints where a frozen page is; that slows every run a little.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";

const NETWORK = { rttMs: 120, downMbps: 5, upMbps: 2 };
const CPU_SLOWDOWN = 4;
const HOLD_MS = 80;
const STUCK_MS = 30_000;
const SESSIONS = 4;
const TURNS = 60;

const { values: options, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "5" },
    cache: { type: "string", default: "cold" },
    settle: { type: "string", default: "2000" },
    trace: { type: "boolean", default: false },
    frames: { type: "boolean", default: false },
    profile: { type: "boolean", default: false },
    debugger: { type: "boolean", default: false },
  },
});
const [cdpUrl, origin, repo, resultsFile] = positionals;
const home = process.env["BENCH_HOME"];
if (!cdpUrl || !origin || !repo || !resultsFile || !home) throw new Error("run switch-bench.sh");
const settleMs = Number(options.settle);

// ---- CDP

type Reply = { id?: number; result?: unknown; error?: { message: string } };
type Event = { method?: string; params?: Record<string, never>; sessionId?: string };

const socket = new WebSocket(cdpUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve);
  socket.addEventListener("error", () => reject(new Error(`cannot reach ${cdpUrl}`)));
});
const waiting = new Map<number, (reply: Reply) => void>();
const listeners = new Set<(event: { method: string; params: any }) => void>();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data)) as Reply & Event;
  if (message.id !== undefined) waiting.get(message.id)?.(message);
  else if (message.method !== undefined) {
    for (const listener of listeners) listener({ method: message.method, params: message.params });
  }
});
let lastId = 0;
async function send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
  lastId += 1;
  const id = lastId;
  const reply = await new Promise<Reply>((resolve) => {
    const timer = setTimeout(() => void explainStuck(method, params, sessionId), STUCK_MS);
    waiting.set(id, (answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  waiting.delete(id);
  if (reply.error !== undefined) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result as T;
}

let isExplaining = false;
/** Says why the browser does not answer, then ends the run. */
async function explainStuck(method: string, params: object, sessionId?: string): Promise<void> {
  if (isExplaining) return;
  isExplaining = true;
  const say = (line: string) => process.stderr.write(`${line}\n`);
  say(`stuck: ${method} ${JSON.stringify(params).slice(0, 300)}`);
  const probe = send<{ result: { value: string } }>(
    "Runtime.evaluate",
    { expression: "location.pathname", returnByValue: true },
    sessionId,
  );
  const path = await Promise.race([probe, Bun.sleep(5_000)]);
  if (path) {
    say(`the page still runs code, at ${path.result.value}`);
    const seen = await Promise.race([
      send<{ result: { value: string } }>(
        "Runtime.evaluate",
        {
          expression:
            "JSON.stringify({ now: Math.round(performance.now()), visible: document.visibilityState, touches: window.__touches }, null, 1)",
          returnByValue: true,
        },
        sessionId,
      ),
      Bun.sleep(5_000),
    ]);
    say(`touch events the page got since the tap: ${seen ? seen.result.value : "no answer"}`);
  } else {
    say("the page is frozen");
    // A few samples: one stack can be a callee that is only passing by.
    for (let i = 0; options.debugger && i < 5; i += 1) {
      const paused = new Promise<any>((resolve) => {
        const listener = ({ method: name, params: event }: { method: string; params: any }) => {
          if (name !== "Debugger.paused") return;
          listeners.delete(listener);
          resolve(event);
        };
        listeners.add(listener);
      });
      void send("Debugger.pause", {}, sessionId);
      const event = await Promise.race([paused, Bun.sleep(5_000)]);
      if (!event) {
        say("no JavaScript to pause: it is stuck in the browser's own code");
        break;
      }
      say(`stack ${i + 1}:`);
      for (const { functionName, url, location } of event.callFrames.slice(0, 40)) {
        say(`  ${functionName || "?"} ${url.split("/").at(-1)}:${location.lineNumber + 1}:${location.columnNumber + 1}`);
      }
      await send("Debugger.resume", {}, sessionId);
      await Bun.sleep(200);
    }
  }
  process.exit(1);
}

type Target = { targetId: string; type: string; url: string };
const { targetInfos } = await send<{ targetInfos: Target[] }>("Target.getTargets");
const target = targetInfos.find(({ type, url }) => type === "page" && url.startsWith(origin));
if (target === undefined) throw new Error(`no page at ${origin}`);
const { sessionId: pageSession } = await send<{ sessionId: string }>("Target.attachToTarget", {
  targetId: target.targetId,
  flatten: true,
});
const page = <T>(method: string, params: object = {}) => send<T>(method, params, pageSession);

async function js<T>(expression: string): Promise<T> {
  const { result, exceptionDetails } = await page<{
    result: { value: T };
    exceptionDetails?: { text: string; exception?: { description?: string } };
  }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails !== undefined) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

async function until(expression: string, what: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await js<boolean>(`!!(${expression})`).catch(() => false)) return;
    await Bun.sleep(50);
  }
  const text = await js<string>("location.pathname + ' ' + document.body.innerText.slice(0, 1500)");
  throw new Error(`timed out: ${what}; at ${text}`);
}

const api = <T>(method: string, path: string, body?: object): Promise<T> =>
  js<T>(`fetch("/api${path}", {
    method: ${JSON.stringify(method)},
    ${body === undefined ? "" : `headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify({ requestId: randomUUID(), ...body }))},`}
  }).then(async (r) => { if (!r.ok) throw new Error(${JSON.stringify(`${method} ${path} `)} + r.status + " " + await r.text()); return r.json(); })`);

// ---- Data

const endOf = (n: number) => `END-OF-SESSION-${n}`;

const prose = (n: number) =>
  `The session store keeps one row per message, and turn ${n} changes how a row is written. `.repeat(
    2 + (n % 4),
  );

const reply = (n: number) =>
  [
    `## Step ${n}`,
    prose(n),
    `- \`src/store/rows-${n}.ts\` holds the merge\n- **${n}** tests cover it\n- the reader keeps its place`,
    "```ts\n" +
      Array.from(
        { length: 6 + (n % 12) },
        (_, i) =>
          `export function mergeRow${n}_${i}(rows: readonly Row[], next: Row): Row[] { return [...rows, next]; }`,
      ).join("\n") +
      "\n```",
    ...(n % 5 === 0 ? ["| file | lines |\n| --- | --- |\n| rows.ts | 120 |\n| merge.ts | 48 |"] : []),
    prose(n + 1),
  ].join("\n\n");

/** A session file as pi writes it: each turn is a prompt, two tool calls and a reply. */
function writeSession(n: number): void {
  const id = randomUUID();
  const lines: object[] = [
    { type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: repo },
  ];
  let parentId: string | null = null;
  let clock = Date.now() - 86_400_000 + n * 1000;
  const push = (message: object) => {
    const entryId = randomUUID().slice(0, 8);
    clock += 1000;
    const timestamp = new Date(clock).toISOString();
    lines.push({ type: "message", id: entryId, parentId, timestamp, message: { ...message, timestamp: clock } });
    parentId = entryId;
  };
  const assistant = (content: object[], stopReason: string) => ({
    role: "assistant",
    content,
    api: "scripted",
    provider: "scripted",
    model: "s1",
    usage: {
      input: 1200,
      output: 400,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1600,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
  });
  for (let turn = 1; turn <= TURNS; turn += 1) {
    const ask = turn === 1 ? `Bench session ${n}` : `Turn ${turn}: ${prose(turn)}`;
    push({ role: "user", content: [{ type: "text", text: ask }] });
    for (const [index, name] of ["read", "bash"].entries()) {
      const toolCallId = `call_${n}_${turn}_${index}`;
      const args =
        name === "read" ? { path: `src/store/rows-${turn}.ts` } : { command: `bun test rows-${turn}` };
      push(
        assistant(
          [
            { type: "text", text: `Looking at part ${turn}.` },
            { type: "toolCall", id: toolCallId, name, arguments: args },
          ],
          "toolUse",
        ),
      );
      const output = Array.from(
        { length: 20 + ((turn * 37) % 180) },
        (_, i) => `${i + 1}  const value${i} = readRow(${turn}, ${i}); // ${i % 7} checked`,
      ).join("\n");
      push({
        role: "toolResult",
        toolCallId,
        toolName: name,
        content: [{ type: "text", text: output }],
        isError: false,
      });
    }
    const text = turn === TURNS ? `${reply(turn)}\n\n${endOf(n)}` : reply(turn);
    push(assistant([{ type: "text", text }], "stop"));
  }
  const folder = join(home!, ".pi/agent/sessions", `--${repo!.slice(1).replaceAll("/", "-")}--`);
  mkdirSync(folder, { recursive: true });
  const stamp = new Date(clock).toISOString().replaceAll(/[:.]/g, "-");
  writeFileSync(join(folder, `${stamp}_${id}.jsonl`), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

const click = (selector: string, text: string) =>
  js<boolean>(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((e) => e.innerText.includes(${JSON.stringify(text)}) && !e.disabled); el?.click(); return !!el; })()`);

async function clickWhenThere(selector: string, text: string): Promise<void> {
  await until(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.innerText.includes(${JSON.stringify(text)}) && !e.disabled)`,
    `button ${text}`,
  );
  await click(selector, text);
}

type Row = { id: string; rootId: string; title: string };
const rows = async () => (await api<{ chats: Row[] }>("GET", "/chats")).chats;

await until("document.querySelector('main')", "the paired app");
for (let n = 1; n <= SESSIONS; n += 1) writeSession(n);
const { project } = await api<{ project: { id: string } }>("POST", "/projects", { path: repo });
const base = `/projects/${project.id}`;
const { sessions } = await api<{ sessions: { savedId: string; firstMessage: string }[] }>(
  "GET",
  `${base}/saved-sessions`,
);
const threadOf = new Map<number, string>();
for (const { savedId, firstMessage } of sessions) {
  const { tree } = await api<{ tree: { id: string } }>(
    "POST",
    `${base}/saved-sessions/resume`,
    { savedId },
  );
  threadOf.set(Number(firstMessage.split(" ").at(-1)), tree.id);
}
if (threadOf.size !== SESSIONS) throw new Error(`resumed ${threadOf.size} of ${SESSIONS} sessions`);

await api("POST", "/roots", { repoPath: repo, projectId: project.id, message: "core: grow a tree" });
let head: Row | undefined;
for (let i = 0; i < 100 && head === undefined; i += 1) {
  const known = new Set(threadOf.values());
  head = (await rows()).find(({ id, rootId }) => id === rootId && !known.has(id));
  await Bun.sleep(100);
}
if (head === undefined) throw new Error("the tree has no head");
await page("Page.enable");
await page("Page.navigate", { url: `${origin}/p/${project.id}/r/${head.id}/t/${head.id}` });
await clickWhenThere("[data-role=build-card] button", "Review");
await clickWhenThere("[data-role=build-card] button", "Start");
let agent: Row | undefined;
for (let i = 0; i < 300 && agent === undefined; i += 1) {
  // Its sibling "Look" waits for it and stays empty.
  agent = (await rows()).find(({ rootId, title }) => rootId === head.id && title === "Write a");
  await Bun.sleep(100);
}
if (agent === undefined) throw new Error("the tree has no agent");

const shell = await api<{ id: string }>("POST", `${base}/shells`, {});
await page("Page.navigate", { url: `${origin}/p/${project.id}/terminal/shell/${shell.id}` });
const type = async (text: string) => {
  await js("document.querySelector('[data-shell-status] textarea').focus()");
  await page("Input.insertText", { text });
};
const pressEnter = async () => {
  for (const kind of ["keyDown", "keyUp"]) {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
    await page("Input.dispatchKeyEvent", { type: kind, ...key });
  }
};
const shellStatus = "document.querySelector('[data-shell-status]')?.dataset.shellStatus";
await until(`${shellStatus} === 'not_started'`, "the shell page");
await type(" ");
await until(`${shellStatus} === 'attached'`, "the shell");
await Bun.sleep(1500);
await type(
  'for i in $(seq 1 2000); do echo "$i GET /api/threads/$i/rows 200 $((i * 7 % 90))ms"; done; echo SHELL-READY-$((6 * 7))',
);
await pressEnter();
await until("document.querySelector('.xterm-rows')?.innerText.includes('SHELL-READY-42')", "output");
// Every thread at rest, so nothing else moves while a switch is timed.
await Bun.sleep(8000);

// ---- The phone

/** Holds every chunk back for half a round trip, each way, in order. */
function pipeLate(from: Socket, to: Socket): void {
  const later = (action: () => void) => setTimeout(action, NETWORK.rttMs / 2);
  from.on("data", (chunk) => later(() => to.write(chunk)));
  from.on("end", () => later(() => to.end()));
  from.on("close", () => later(() => to.destroy()));
  from.on("error", () => undefined);
}
const proxy = createServer((client) => {
  const server = connect(Number(new URL(origin).port), "127.0.0.1");
  client.setNoDelay(true);
  server.setNoDelay(true);
  pipeLate(client, server);
  pipeLate(server, client);
});
await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
/** Cookies ignore the port, so the browser is signed in here too. */
const slowOrigin = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

await page("Emulation.setDeviceMetricsOverride", {
  width: 390,
  height: 844,
  deviceScaleFactor: 3,
  mobile: true,
});
await page("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
await page("Network.enable");
await page("Page.addScriptToEvaluateOnNewDocument", {
  source: `
  window.__shift = 0;
  window.__moved = [];
  window.__touches = [];
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel", "pointerdown", "pointerup", "pointercancel", "click"]) {
    addEventListener(type, (e) => {
      // Read a moment later: did the element under the finger leave the page?
      const seen = { type, at: Math.round(performance.now()), on: nameOf(e.target) };
      window.__touches.push(seen);
      setTimeout(() => { seen.stillThere = e.target.isConnected; seen.prevented = e.defaultPrevented; }, 300);
    }, { capture: true, passive: true });
  }
  const nameOf = (node) => {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return el ? el.tagName.toLowerCase() + " " + (el.ariaLabel ?? el.className ?? "").toString().slice(0, 60) : "gone";
  };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      window.__shift += e.value;
      window.__moved.push(e.value.toFixed(3) + " at " + Math.round(e.startTime - (window.__tapAt ?? 0)) + " ms: " + e.sources
        .map((s) => nameOf(s.node) + " y " + s.previousRect.y + "+" + s.previousRect.height + " -> " + s.currentRect.y + "+" + s.currentRect.height)
        .join("; "));
    }
  })
    .observe({ type: "layout-shift", buffered: true });
  // Where the transcript stands after each painted frame: does it jump once it can be seen?
  window.__watch = (start) => {
    const y = (el, side) => el ? Math.round(el.getBoundingClientRect()[side]) : "-";
    let last = "";
    const read = () => {
      const at = performance.now() - start;
      const rows = document.querySelector('section[aria-label="Conversation"] [data-testid="virtuoso-item-list"]');
      const all = rows ? [...rows.querySelectorAll("[data-row-index]")] : [];
      const seen = [
        rows ? getComputedStyle(rows).visibility : "no list",
        "scroll " + Math.round(scrollY) + " of " + (document.documentElement.scrollHeight - innerHeight),
        "rows " + (all[0]?.dataset.rowIndex ?? "-") + " to " + (all.at(-1)?.dataset.rowIndex ?? "-"),
        "last row " + y(all.at(-1), "top") + " to " + y(all.at(-1), "bottom"),
        "composer " + y(document.querySelector('form[aria-label="Message"]'), "top"),
      ].join(", ");
      if (seen !== last) window.__frames.push(Math.round(at) + " ms: " + seen);
      last = seen;
      if (at < 1800) requestAnimationFrame(() => setTimeout(read));
    };
    requestAnimationFrame(() => setTimeout(read));
  };
  window.__arm = (path, scope, text, isWatched) => {
    window.__shown = undefined;
    window.__frames = [];
    const inView = () => location.pathname === path &&
      [...document.querySelectorAll(scope)].some((root) => root.textContent.includes(text) && isShown(root));
    const isShown = (root) => {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      while (walk.nextNode()) {
        if (!walk.currentNode.data.includes(text)) continue;
        const el = walk.currentNode.parentElement;
        range.selectNodeContents(walk.currentNode);
        const box = range.getBoundingClientRect();
        if (box.height > 0 && box.bottom > 0 && box.top < innerHeight && box.left < innerWidth &&
          el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
      }
      return false;
    };
    addEventListener("touchstart", () => {
      const start = performance.now();
      window.__tapAt = start;
      if (isWatched) window.__watch(start);
      const look = () => {
        // The frame that shows it is painted by the next one.
        if (inView()) requestAnimationFrame(() => { window.__shown = performance.now() - start; });
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, { capture: true, once: true });
  };`,
});

const emulate = async (slow: boolean) => {
  await page("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: slow ? (NETWORK.downMbps * 1e6) / 8 : -1,
    uploadThroughput: slow ? (NETWORK.upMbps * 1e6) / 8 : -1,
  });
  await page("Emulation.setCPUThrottlingRate", { rate: slow ? CPU_SLOWDOWN : 1 });
};

type Traffic = { at: number; what: string; bytes: number; tookMs?: number };
let traffic: Traffic[] = [];
let tapAt = 0;
const requests = new Map<string, { at: number; what: string }>();
listeners.add(({ method, params }) => {
  const at = Date.now() - tapAt;
  if (method === "Network.requestWillBeSent") {
    requests.set(params.requestId, { at, what: `${params.request.method} ${params.request.url.replace(slowOrigin, "")}` });
  } else if (method === "Network.loadingFinished") {
    const sent = requests.get(params.requestId);
    if (sent) traffic.push({ ...sent, bytes: params.encodedDataLength, tookMs: at - sent.at });
  } else if (method === "Network.webSocketCreated") {
    traffic.push({ at, what: `socket ${params.url.replace(/^ws:\/\/[^/]+/, "")}`, bytes: 0 });
  } else if (method === "Network.webSocketFrameReceived" || method === "Network.webSocketFrameSent") {
    const { payloadData, opcode } = params.response;
    const arrow = method.endsWith("Sent") ? "->" : "<-";
    const kind = opcode === 1 ? payloadData.slice(0, 90) : "binary";
    traffic.push({ at, what: `frame ${arrow} ${kind}`, bytes: payloadData.length });
  }
});

const listLink = (href: string) => `nav[aria-label="Sessions"] a[href*="${href}"]`;
const SWITCHER = 'nav[aria-label="Agents in this session"]';

/** Page code for the link on screen: hidden chats stay in the page, with links of their own. */
const shownLink = (link: string) =>
  `[...document.querySelectorAll(${JSON.stringify(link)})].find((el) => el.checkVisibility())`;

async function tap(
  link: string,
  scope: string,
  text: string,
  profileFile?: string,
  isWatched = false,
): Promise<{ ms: number; shift: number }> {
  await until(shownLink(link), link);
  const { x, y } = await js<{ x: number; y: number }>(`(() => {
    const el = ${shownLink(link)};
    el.scrollIntoView({ block: "center" });
    const box = el.getBoundingClientRect();
    return { x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 };
  })()`);
  await Bun.sleep(settleMs);
  await js(`window.__shift = 0; window.__moved = []; window.__touches = []; window.__arm(${shownLink(link)}.pathname, ${JSON.stringify(scope)}, ${JSON.stringify(text)}, ${isWatched})`);
  if (profileFile !== undefined) await page("Profiler.start");
  traffic = [];
  tapAt = Date.now();
  const points = [{ x, y }];
  await page("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points });
  await Bun.sleep(HOLD_MS);
  await page("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await until("window.__shown !== undefined", `${text} after a tap on ${link}`).catch(async (error) => {
    // Did the tap miss the link, or did the link go away under the finger?
    const seen = await js<string>(`(() => {
      const box = ${shownLink(link)}?.getBoundingClientRect();
      return JSON.stringify({ touches: window.__touches, link: box && [box.x, box.y, box.width, box.height] });
    })()`);
    print(`tap at ${Math.round(x)}, ${Math.round(y)}: ${seen}`);
    throw error;
  });
  const ms = await js<number>("window.__shown");
  if (profileFile !== undefined) {
    const { profile } = await page<{ profile: object }>("Profiler.stop");
    writeFileSync(profileFile, JSON.stringify(profile));
  }
  // Late requests and shifts belong to this switch too.
  await Bun.sleep(1000);
  return { ms: Math.round(ms), shift: await js<number>("window.__shift") };
}

const toList = async () => {
  // A shell names its back link, a chat writes it out.
  await js(`[...document.querySelectorAll('main a, a[aria-label="Sessions"]')]
    .find((a) => (a.ariaLabel ?? a.innerText.trim()) === "Sessions").click()`);
  await until(`location.pathname.endsWith("/terminal")`, "the session list");
};

const KINDS = ["session first", "session next", "session back", "agent", "agent back", "shell first", "shell back"] as const;
type Kind = (typeof KINDS)[number];
const times = new Map<Kind, number[]>(KINDS.map((kind) => [kind, []]));
const shifts = new Map<Kind, number[]>(KINDS.map((kind) => [kind, []]));
const traces: Record<string, Traffic[]> = {};

const head1 = threadOf.get(1)!;
const head2 = threadOf.get(2)!;
const shellLink = listLink(`/terminal/shell/${shell.id}`);
const print = (line: string) => process.stdout.write(`${line}\n`);
const CHAT = 'section[aria-label="Conversation"]';
const ROW = `${CHAT} [data-row-key]`;
const agentLink = `${SWITCHER} a[href*="/t/${agent.id}"]`;
type Step = {
  kind?: Kind;
  link: string;
  scope: string;
  text: string;
  stay?: boolean;
  /** Left out when this is on the page already. */
  unless?: string;
};
const steps: readonly Step[] = [
  { kind: "session first", link: listLink(`/t/${head1}`), scope: ROW, text: endOf(1) },
  { kind: "session next", link: listLink(`/t/${head2}`), scope: ROW, text: endOf(2) },
  { kind: "session back", link: listLink(`/t/${head1}`), scope: ROW, text: endOf(1) },
  // The head's page holds the switcher row.
  { link: listLink(`/t/${head.id}`), scope: CHAT, text: head.title, stay: true },
  {
    link: `${SWITCHER} a[aria-label^="Next"]`,
    scope: "main",
    text: "scripted: look and edit",
    stay: true,
    unless: agentLink,
  },
  { kind: "agent", link: agentLink, scope: ROW, text: "scripted: write a", stay: true },
  // Whoever is next to the agent; any text of its page will do.
  { link: `${SWITCHER} a`, scope: CHAT, text: "", stay: true },
  { kind: "agent back", link: agentLink, scope: ROW, text: "scripted: write a" },
  { kind: "shell first", link: shellLink, scope: ".xterm-rows", text: "SHELL-READY-42" },
  { kind: "shell back", link: shellLink, scope: ".xterm-rows", text: "SHELL-READY-42" },
];

const LOADED = { session: head.id, agent: agent.id };
const loadShifts: Record<string, number[]> = { session: [], agent: [] };
const printMoved = async (what: string) => {
  for (const line of await js<string[]>("window.__moved")) print(`moved, ${what}: ${line}`);
};

if (options.profile) await page("Profiler.enable");
if (options.debugger) await page("Debugger.enable");
for (let run = 1; run <= Number(options.runs); run += 1) {
  await emulate(false);
  await page("Page.navigate", { url: "about:blank" });
  if (options.cache === "cold") await page("Network.clearBrowserCache");
  await emulate(true);
  await page("Page.navigate", { url: `${slowOrigin}/p/${project.id}/terminal` });
  await until(`document.querySelector(${JSON.stringify(shellLink)})`, "the session list");
  for (const { kind, link, scope, text, stay, unless } of steps) {
    if (unless !== undefined) {
      await until(shownLink(link), link);
      if (await js<boolean>(`!!${shownLink(unless)}`)) continue;
    }
    const isProfiled = options.profile && kind !== undefined && run === Number(options.runs);
    const profileFile = `${resultsFile}.${kind?.replace(" ", "-")}.cpuprofile`;
    const isWatched = options.frames && scope === ROW;
    const { ms, shift } = await tap(link, scope, text, isProfiled ? profileFile : undefined, isWatched);
    if (isWatched) {
      for (const line of await js<string[]>("window.__frames")) print(`frame, ${kind} ${run}: ${line}`);
    }
    if (kind !== undefined) {
      if (options.trace) print(`${kind}: ${ms} ms`);
      times.get(kind)!.push(ms);
      shifts.get(kind)!.push(shift);
      if (options.trace && run === 1) traces[kind] = traffic;
    }
    if (options.trace && run === 1) await printMoved(kind ?? "head");
    if (stay !== true) await toList();
  }
  // A page opened on its own, with nothing in memory yet.
  for (const [name, id] of Object.entries(LOADED)) {
    await page("Page.navigate", { url: "about:blank" });
    await page("Page.navigate", { url: `${slowOrigin}/p/${project.id}/r/${head.id}/t/${id}` });
    await until(`document.querySelector(${JSON.stringify(`${SWITCHER} a`)})`, "the agent switcher");
    await Bun.sleep(1500);
    loadShifts[name].push(await js<number>("window.__shift"));
    if (options.trace && run === 1) await printMoved(`${name} page load`);
  }
  print(`run ${run}: ${KINDS.map((kind) => `${kind} ${times.get(kind)!.at(-1)}`).join(", ")}`);
}

const median = (list: readonly number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]!;
print(
  `\n390x844 touch, ${NETWORK.rttMs} ms RTT, ${NETWORK.downMbps}/${NETWORK.upMbps} Mbit/s, CPU ${CPU_SLOWDOWN}x slower, ${options.cache} HTTP cache, ${settleMs} ms on the list before a tap, ${options.runs} runs`,
);
print("| switch | median ms | worst ms | median layout shift |\n| --- | --- | --- | --- |");
for (const kind of KINDS) {
  const list = times.get(kind)!;
  print(`| ${kind} | ${median(list)} | ${Math.max(...list)} | ${median(shifts.get(kind)!).toFixed(3)} |`);
}
for (const [name, list] of Object.entries(loadShifts)) {
  print(`Median layout shift of loading a page with the agent switcher, ${name}: ${median(list).toFixed(3)}`);
}
for (const [kind, list] of Object.entries(traces)) {
  print(`\n${kind}: ms after the tap, duration, bytes`);
  for (const { at, tookMs, bytes, what } of list.toSorted((a, b) => a.at - b.at)) {
    print(`${String(at).padStart(6)} ${String(tookMs ?? "").padStart(6)} ${String(bytes).padStart(8)}  ${what}`);
  }
}
writeFileSync(
  resultsFile,
  JSON.stringify({ options, network: NETWORK, times: Object.fromEntries(times), shifts: Object.fromEntries(shifts), traces }, null, 2),
);
await emulate(false);
socket.close();
proxy.close();
process.exit(0);
