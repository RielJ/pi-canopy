/**
 * Real wheel input at a point of the page, one event about every 16 ms as a trackpad sends them.
 * `agent-browser mouse wheel` does not reach the element under the mouse, and one process per event
 * is slower than a hand.
 *
 *   bun wheel.ts <browser CDP url> <page origin> <x> <y> <deltaY> <count>
 */
const [cdpUrl, origin, ...numbers] = process.argv.slice(2);
const [x, y, deltaY, count] = numbers.map(Number);
if (cdpUrl === undefined || origin === undefined || count === undefined || Number.isNaN(count)) {
  throw new Error("usage: wheel.ts <cdp url> <origin> <x> <y> <deltaY> <count>");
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
for (let i = 0; i < count; i += 1) {
  const wheel = { type: "mouseWheel", x, y, deltaX: 0, deltaY };
  sent.push(send("Input.dispatchMouseEvent", wheel, sessionId));
  await Bun.sleep(16);
}
await Promise.all(sent);
socket.close();
