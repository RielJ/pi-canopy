/**
 * Caps the context window pi sees for every model, whatever the user's pi config says.
 *
 * pi reads `model.contextWindow` for two things: when to compact (and the usage it reports), and
 * how large an answer a request may ask for. Only the first is capped. Models read from the runtime
 * are capped copies; a request made with one goes out with the model's own window again.
 */
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";

/**
 * The largest context window a session works with, in tokens. It protects cost and answer quality:
 * without it a model with a 1M window is compacted only near 1M, and every step resends all of it.
 * It triggers compaction; it is no hard limit, so one step with large tool results can pass it.
 */
export const MAX_CONTEXT_WINDOW = 200_000;

/** The model's own window, on capped copies. A symbol key, so `{ ...model }` keeps it. */
const OWN_WINDOW = Symbol("canopy.ownContextWindow");

type Capped = { [OWN_WINDOW]?: number };

/** One copy per model: pi compares models by identity when it refreshes a session's model. */
const copies = new WeakMap<Model<Api>, Model<Api>>();

export function capModel(model: Model<Api>): Model<Api> {
  if (!(model.contextWindow > MAX_CONTEXT_WINDOW)) return model;
  const known = copies.get(model);
  if (known) return known;
  const capped: Model<Api> & Capped = {
    ...model,
    contextWindow: MAX_CONTEXT_WINDOW,
    [OWN_WINDOW]: model.contextWindow,
  };
  copies.set(model, capped);
  return capped;
}

/** The model as a request must see it. A window an extension set itself on a copy stays. */
function uncapModel<TApi extends Api>(model: Model<TApi> & Capped): Model<TApi> {
  const own = model[OWN_WINDOW];
  if (own === undefined || model.contextWindow !== MAX_CONTEXT_WINDOW) return model;
  return { ...model, contextWindow: own };
}

/**
 * A view of `runtime` that hands out capped models. The runtime itself, its catalog and
 * `models.json` stay as they are, and its own calls (routing, auth) see the real models.
 */
export function capContextWindows(runtime: ModelRuntime): ModelRuntime {
  const capped: Partial<ModelRuntime> = {
    getModel: (provider, id) => capOptional(runtime.getModel(provider, id)),
    getPhysicalModel: (provider, id) => capOptional(runtime.getPhysicalModel(provider, id)),
    getModels: (provider) => runtime.getModels(provider).map(capModel),
    getAvailable: async (provider, options) =>
      (await runtime.getAvailable(provider, options)).map(capModel),
    getAvailableSnapshot: () => runtime.getAvailableSnapshot().map(capModel),
    resolveModel: async (model, messages, options) => {
      const route = await runtime.resolveModel(uncapModel(model), messages, options);
      return { ...route, model: capModel(route.model) };
    },
    stream: (model, context, options) => runtime.stream(uncapModel(model), context, options),
    complete: (model, context, options) => runtime.complete(uncapModel(model), context, options),
    streamSimple: (model, context, options) =>
      runtime.streamSimple(uncapModel(model), context, options),
    completeSimple: (model, context, options) =>
      runtime.completeSimple(uncapModel(model), context, options),
    streamDeferred: (model, handle, options) =>
      runtime.streamDeferred(uncapModel(model), handle, options),
    fetchDeferred: (model, handle, options) =>
      runtime.fetchDeferred(uncapModel(model), handle, options),
    cancelDeferred: (model, handle, options) =>
      runtime.cancelDeferred(uncapModel(model), handle, options),
  };
  return new Proxy(runtime, {
    get(target, key) {
      // The user's pi can be older than the bundled one: a method it lacks stays absent.
      if (key in target && Object.hasOwn(capped, key)) return Reflect.get(capped, key);
      const value: unknown = Reflect.get(target, key, target);
      // Bound to the runtime, so its own state changes land there and not on the view.
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Caps models handed straight to the session. An extension can call `pi.setModel` with a model it
 * built itself or read from a provider, which the runtime never handed out.
 */
export function capSessionModel(session: AgentSession): void {
  const setModel = session.setModel.bind(session);
  session.setModel = (model, options) => setModel(capModel(model), options);
}

function capOptional(model: Model<Api> | undefined): Model<Api> | undefined {
  return model && capModel(model);
}
