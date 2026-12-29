/**
 * Real wheel input at a point of the page, one event about every 16 ms as a trackpad sends them.
 * `agent-browser mouse wheel` does not reach the element under the mouse, and one process per event
 * is slower than a hand.
 *
 * With `touch`, one finger goes down at the point, moves by -deltaY `count` times and lifts, so the
 * browser itself decides what the swipe scrolls. A wheel can scroll a page that a finger cannot.
 *
 *   bun wheel.ts <browser CDP url> <page origin> <x> <y> <deltaY> <count> [touch]
 */
const [cdpUrl, origin, ...rest] = process.argv.slice(2);
const isTouch = rest[4] === "touch";
const [x = 0, y = 0, deltaY = 0, count] = rest.slice(0, 4).map(Number);
if (cdpUrl === undefined || origin === undefined || count === undefined || Number.isNaN(count)) {
  throw new Error("usage: wheel.ts <cdp url> <origin> <x> <y> <deltaY> <count> [touch]");
}

type Reply = { id?: number; result?: unknown; error?: { message: string } };
type Target = { targetId: string; type: string; url: string };

const socket = new WebSocket(cdpUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve);
  socket.addEventListener("error", () => reject(new Error(`cannot reach ${cdpUrl}`)));
});

const waiting = new Map<number, (reply: Reply) => void>();
socket.addEventListener("message", (event) => {
  const reply = JSON.parse(String(event.data)) as Reply;
  if (reply.id !== undefined) waiting.get(reply.id)?.(reply);
});
let lastId = 0;
async function send<T>(method: string, params: object, sessionId?: string): Promise<T> {
  lastId += 1;
  const id = lastId;
  const reply = await new Promise<Reply>((resolve) => {
    waiting.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  if (reply.error !== undefined) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result as T;
}

const { targetInfos } = await send<{ targetInfos: Target[] }>("Target.getTargets", {});
const page = targetInfos.find((target) => target.type === "page" && target.url.startsWith(origin));
if (page === undefined) throw new Error(`no page at ${origin}`);
const { sessionId } = await send<{ sessionId: string }>("Target.attachToTarget", {
  targetId: page.targetId,
  flatten: true,
});
const sent: Promise<unknown>[] = [];
const touch = (type: string, touchPoints: object[]) =>
  send("Input.dispatchTouchEvent", { type, touchPoints }, sessionId);
if (isTouch) {
  await send("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
  await touch("touchStart", [{ x, y }]);
}
for (let i = 0; i < count; i += 1) {
  if (isTouch) {
    sent.push(touch("touchMove", [{ x, y: y - deltaY * (i + 1) }]));
  } else {
    const wheel = { type: "mouseWheel", x, y, deltaX: 0, deltaY };
    sent.push(send("Input.dispatchMouseEvent", wheel, sessionId));
  }
  await Bun.sleep(16);
}
await Promise.all(sent);
if (isTouch) {
  // Held still first, so the lift starts no fling.
  await Bun.sleep(120);
  await touch("touchEnd", []);
}
socket.close();
