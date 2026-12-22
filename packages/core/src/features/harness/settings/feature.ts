/**
 * The harness pages of Settings: each harness's models, small model and deny lists. List it after
 * the settings feature.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type {
  HarnessEntry,
  ListHarnessesResponse,
} from "@pi-canopy/shared/settings/harness-settings";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { SettingsFeature } from "@/features/settings/feature";
import type { Harness, HarnessModels } from "../port/harness";
import type { HarnessRegistry } from "../registry/registry";

/** A harness whose settings take longer is listed as failed. */
const VIEW_TIMEOUT_MS = 10_000;

export function createHarnessSettingsFeature({
  settings: settingsFeature,
  registry,
  viewTimeoutMs = VIEW_TIMEOUT_MS,
}: {
  settings: Pick<SettingsFeature, "settings">;
  registry: HarnessRegistry;
  viewTimeoutMs?: number;
}): ServerFeature {
  const harness = (id: string): Harness => {
    const found = registry.get(id);
    if (found.ok) return found.value;
    throw new ApiRouteError({ status: 404, code: "not_found", message: `No harness ${id}` });
  };

  const modelsOf = async (id: string): Promise<HarnessModels> => {
    const listed = await harness(id).models();
    if (listed.ok) return listed.value;
    throw new ApiRouteError({
      status: 503,
      code: "harness_unavailable",
      message: `${listed.error.reason} ${listed.error.fixHint}`,
    });
  };

  const entryOf = async (id: HarnessId, log: Logger): Promise<HarnessEntry> => {
    const { settingsPanel } = harness(id).capabilities;
    if (!settingsPanel.on) {
      return { state: "noSettings", harness: id, reason: settingsPanel.reason };
    }
    const timer = new AbortController();
    try {
      const settings = await Promise.race([
        settingsPanel.settingsView(),
        sleep(viewTimeoutMs, undefined, { signal: timer.signal }).then(() => {
          throw new Error(`no answer in ${viewTimeoutMs / 1000} s`);
        }),
      ]);
      return { state: "ready", settings };
    } catch (error) {
      log.warn({ err: error, harness: id }, "harness settings did not load");
      const message = error instanceof Error ? error.message : String(error);
      return {
        state: "failed",
        harness: id,
        reason: `The ${id} settings did not load: ${message}`,
        fixHint: `Try again. If it keeps failing, run \`${id}\` in a terminal to see whether it starts, then restart canopy.`,
      };
    } finally {
      timer.abort();
    }
  };

  return {
    name: "harness-settings",
    routes({ api, log }) {
      const settings = settingsFeature.settings();

      const list = async (): Promise<ListHarnessesResponse> => ({
        harnesses: await Promise.all(registry.ids().map((id) => entryOf(id, log))),
      });

      registerRoute<typeof contractRoutes.listModels, ApiEnv>(
        api,
        contractRoutes.listModels,
        async ({ query }) => {
          const { models, defaultModel } = await modelsOf(query.harness);
          return { harness: query.harness, models: [...models], defaultModel };
        },
      );
      registerRoute<typeof contractRoutes.listHarnesses, ApiEnv>(
        api,
        contractRoutes.listHarnesses,
        list,
      );
      registerRoute<typeof contractRoutes.setSmallModel, ApiEnv>(
        api,
        contractRoutes.setSmallModel,
        async ({ params, body: { smallModel } }) => {
          harness(params.harness);
          if (smallModel !== null) {
            const { provider, id } = smallModel;
            const { models } = await modelsOf(params.harness);
            if (!models.some((model) => model.provider === provider && model.id === id)) {
              throw new ApiRouteError({
                status: 400,
                code: "invalid",
                message: `${params.harness} has no model ${provider}/${id}`,
              });
            }
          }
          settings.putSmallModel({ harness: params.harness, smallModel });
          return list();
        },
      );
      registerRoute<typeof contractRoutes.setDenyList, ApiEnv>(
        api,
        contractRoutes.setDenyList,
        ({ body: { hostClass, entries } }) => {
          // The route's path names the harness.
          settings.putDenyList({ harness: "pi", hostClass, entries });
          return list();
        },
      );
    },
  };
}
