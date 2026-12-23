import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/features/auth/session";
import { PairDeviceDialog } from "@/features/pair-device/pair-device-dialog";
import { usePairDevice } from "@/features/pair-device/use-pair-device";
import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { useNow } from "@/features/chat-list/use-now";
import { ApiRequestError, errorMessage } from "@/lib/api/errors";
import { SmartphoneIcon } from "lucide-react";
import { useId, useState } from "react";
import type { ThisDevice } from "@pi-canopy/shared/devices/shell-access";
import { SettingsSection } from "../settings-section";
import { deviceLabel } from "./device-label";
import { liveDeviceRows, type DeviceRow } from "./live-sessions";
import {
  useDeviceSessions,
  useRevokeDeviceSession,
  useRevokeOtherDeviceSessions,
  useSetDeviceShells,
  useShellsByDevice,
  useThisDevice,
} from "./queries";

/** Built once: constructing an `Intl.DateTimeFormat` is costly and the options never change. */
const SIGNED_IN_DATE = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

/**
 * better-auth's `list-sessions` answers 403 `SESSION_NOT_FRESH` once the caller's session is older
 * than `session.freshAge` (default one day, `better-auth/dist/api/routes/session.mjs:335-346`).
 */
function isNotFresh(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    (error.failure.kind === "http" || error.failure.kind === "api") &&
    error.failure.status === 403
  );
}

/**
 * Devices (spec §8): every live session of the owner, with Revoke on each other device and
 * "Sign out all other devices". This device is marked and cannot be revoked here. Shell access
 * (SH-7) changes only from the machine canopy runs on; elsewhere this device's own is shown.
 */
export function DevicesSection() {
  const pairDevice = usePairDevice();
  return (
    <SettingsSection
      id="devices"
      title="Devices"
      description="Browsers paired with this server. A shell gives a device full control of the machine canopy runs on, so shells start off."
      action={
        <Button
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          onClick={(event) => pairDevice.openFrom(event.currentTarget)}
        >
          <SmartphoneIcon aria-hidden />
          Pair a device
        </Button>
      }
    >
      <DeviceList />
      <PairDeviceDialog pair={pairDevice} />
    </SettingsSection>
  );
}

function DeviceList() {
  const sessions = useDeviceSessions();
  const current = useSession();
  const now = useNow();
  const revoke = useRevokeDeviceSession();
  const thisDevice = useThisDevice().data;
  const setShells = useSetDeviceShells();
  const openShells = useShellsByDevice().data;
  if (sessions.data === undefined) {
    if (!sessions.isError) {
      return (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Loading devices…
        </p>
      );
    }
    return (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        <p className="text-pretty text-destructive">
          {isNotFresh(sessions.error)
            ? "The server lists devices only for a session paired in the last day. Pair this device again to see them."
            : errorMessage(sessions.error)}
        </p>
        <Button
          type="button"
          variant="outline"
          className="h-11 md:h-9"
          onClick={() => void sessions.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  }
  const rows = liveDeviceRows({
    sessions: sessions.data,
    currentId: current.data?.session.id ?? null,
    now,
  });
  const others = rows.filter((row) => !row.current).length;
  const pendingToken = revoke.isPending ? revoke.variables : null;
  return (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No devices are signed in.</p>
      ) : (
        <ul aria-label="Devices" className="flex flex-col divide-y rounded-lg border">
          {rows.map((row) => (
            <DeviceItem
              key={row.session.id}
              row={row}
              now={now}
              revoking={pendingToken === row.session.token}
              disabled={revoke.isPending}
              onRevoke={() => revoke.mutate(row.session.token)}
              runsCanopy={row.current && thisDevice?.local === true}
              openShells={openShells?.[row.session.id] ?? 0}
              shells={
                thisDevice === undefined
                  ? null
                  : shellSwitchOf({
                      row,
                      thisDevice,
                      pending: setShells.isPending ? setShells.variables : null,
                    })
              }
              onShellsChange={(allowed) => setShells.mutate({ id: row.session.id, allowed })}
            />
          ))}
        </ul>
      )}
      {thisDevice?.local === false ? (
        <p className="text-sm text-pretty text-muted-foreground">
          To allow shells on a device, open Settings on the machine canopy runs on.
        </p>
      ) : null}
      {setShells.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(setShells.error)}
        </p>
      ) : null}
      {revoke.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(revoke.error)}
        </p>
      ) : null}
      {others > 0 ? <SignOutOthers count={others} /> : null}
    </div>
  );
}

type ShellSwitch = { readonly on: boolean; readonly locked: boolean };

/**
 * The Shells switch of one row, or null for none. This device's own is always locked: the machine
 * canopy runs on has shells anyway, and another device may not allow itself.
 */
function shellSwitchOf({
  row,
  thisDevice,
  pending,
}: {
  row: DeviceRow;
  thisDevice: ThisDevice;
  /** The change on its way to the server, shown at once. */
  pending: { readonly id: string; readonly allowed: boolean } | null;
}): ShellSwitch | null {
  if (row.current) return { on: thisDevice.shells, locked: true };
  if (!thisDevice.local) return null;
  if (pending?.id === row.session.id) return { on: pending.allowed, locked: true };
  return { on: row.session.shellAccess === true, locked: pending !== null };
}

function DeviceItem({
  row,
  now,
  revoking,
  disabled,
  onRevoke,
  runsCanopy,
  openShells,
  shells,
  onShellsChange,
}: {
  row: DeviceRow;
  now: number;
  revoking: boolean;
  disabled: boolean;
  onRevoke: () => void;
  /** This row is the browser on the machine canopy runs on. */
  runsCanopy: boolean;
  /** Shells it shows now. */
  openShells: number;
  shells: ShellSwitch | null;
  onShellsChange: (allowed: boolean) => void;
}) {
  const switchId = useId();
  const { session, current } = row;
  const browser = deviceLabel(session.userAgent);
  const label =
    session.tailscaleDeviceName == null ? browser : `${session.tailscaleDeviceName} · ${browser}`;
  const lastActive = formatRelativeTime(session.updatedAt.getTime(), now);
  return (
    <li className="flex flex-col gap-3 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 font-medium break-words">{label}</span>
          {current ? <Badge variant="secondary">This device</Badge> : null}
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          <span className="whitespace-nowrap">
            {runsCanopy ? "Runs canopy" : `Signed in ${SIGNED_IN_DATE.format(session.createdAt)}`}
          </span>
          {" · "}
          <span className="whitespace-nowrap">
            {lastActive === "just now" ? "Active just now" : `Active ${lastActive} ago`}
          </span>
          {openShells === 0 ? null : (
            <>
              {" · "}
              <span className="whitespace-nowrap">
                {openShells === 1 ? "1 open shell" : `${openShells} open shells`}
              </span>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-6">
        {shells === null ? null : (
          <div className="flex min-h-11 items-center gap-2.5 md:min-h-9">
            <label htmlFor={switchId} className="text-sm text-muted-foreground">
              Shells
            </label>
            <Switch
              id={switchId}
              aria-label={`Shells on ${label}`}
              checked={shells.on}
              disabled={shells.locked}
              onCheckedChange={onShellsChange}
            />
          </div>
        )}
        {current ? null : (
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={disabled}
            aria-label={`Revoke ${label}`}
            onClick={onRevoke}
          >
            {revoking ? <Spinner /> : null}
            Revoke
          </Button>
        )}
      </div>
    </li>
  );
}

function SignOutOthers({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const revokeOthers = useRevokeOtherDeviceSessions();
  return (
    <div>
      <Button
        type="button"
        variant="destructive"
        className="h-11 md:h-9"
        onClick={() => {
          revokeOthers.reset();
          setOpen(true);
        }}
      >
        Sign out all other devices
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out all other devices?</AlertDialogTitle>
            <AlertDialogDescription>
              {count === 1 ? "1 other device" : `${count} other devices`} will need to pair again.
              This device stays signed in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeOthers.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(revokeOthers.error)}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11 md:h-9" disabled={revokeOthers.isPending}>
              Cancel
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              className="h-11 md:h-9"
              disabled={revokeOthers.isPending}
              onClick={() => revokeOthers.mutate(undefined, { onSuccess: () => setOpen(false) })}
            >
              {revokeOthers.isPending ? <Spinner /> : null}
              Sign out others
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
