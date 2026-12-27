import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResponsivePanel } from "@/components/ui/responsive-panel";
import { Spinner } from "@/components/ui/spinner";
import { useNow } from "@/features/chat-list/use-now";
import { CopyButton, copyText } from "@/features/files/copy-button";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { PairAddressCheck, PairLinkView } from "@pi-canopy/shared/devices/pairing";
import { RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useId } from "react";
import { formatCountdown } from "./countdown";
import { type PairDevice, usePairAddressCheck } from "./use-pair-device";

/** The QR's side in CSS pixels. With its padding it fits a 375px phone's sheet. */
const QR_SIZE = 208;

/**
 * Pair a device: a QR code for a fresh single-use pairing link, the link with Copy, and how long
 * it has left. `pair` (from `usePairDevice`) owns the open state and mints the link on open.
 * The link is a credential: it is shown, never logged.
 */
export function PairDeviceDialog({ pair }: { pair: PairDevice }) {
  return (
    <ResponsivePanel
      panel={pair}
      title="Pair a device"
      description="A single-use link that signs in a phone or another browser. Scan its QR code with the phone's camera."
    >
      <PairDeviceBody pair={pair} />
    </ResponsivePanel>
  );
}

function PairDeviceBody({ pair }: { pair: PairDevice }) {
  const { mint } = pair;
  if (mint.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        <p className="text-pretty text-destructive">
          Couldn't make a pairing link. {errorMessage(mint.error)}
        </p>
        <Button type="button" variant="outline" className="h-11 md:h-9" onClick={pair.mintLink}>
          Try again
        </Button>
      </div>
    );
  }
  if (mint.data === undefined) {
    return (
      <p className="flex min-h-58 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Making a link…
      </p>
    );
  }
  // Keyed by the link, so a new one restarts the countdown from its own expiry.
  return <PairLink key={mint.data.url} link={mint.data} onNewLink={pair.mintLink} />;
}

function PairLink({ link, onNewLink }: { link: PairLinkView; onNewLink: () => void }) {
  const now = useNow(1000);
  const inputId = useId();
  const address = usePairAddressCheck({ enabled: link.reachable });
  const remaining = Date.parse(link.expiresAt) - now;
  const expired = remaining <= 0;
  const newLink = (
    <Button type="button" className="h-11 md:h-9" onClick={onNewLink}>
      <RefreshCwIcon aria-hidden />
      New link
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {link.reachable ? (
        <div className="flex flex-col items-center gap-2">
          <div className="relative">
            <div
              className={cn(
                "rounded-xl bg-white p-3 ring-1 ring-foreground/10 transition-opacity duration-200 ease-out",
                expired && "opacity-15",
              )}
            >
              <QRCodeSVG
                value={link.url}
                size={QR_SIZE}
                marginSize={0}
                role="img"
                aria-label={expired ? "Expired QR code" : "QR code for the pairing link"}
                className="block"
              />
            </div>
            {expired ? (
              <div className="absolute inset-0 grid place-items-center">{newLink}</div>
            ) : null}
          </div>
          <p className="text-center text-sm text-pretty text-muted-foreground">
            Works once. Scan with the phone's camera.
          </p>
        </div>
      ) : (
        <UnreachableWarning localOrigin={link.localOrigin} />
      )}
      {address === undefined || address.result === "this_server" ? null : (
        <AddressWarning address={address} localOrigin={link.localOrigin} />
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-sm font-medium">
          {link.reachable ? "Or open this link on the device" : "Link for a device on this network"}
        </label>
        <div className="flex items-center gap-2">
          <Input
            id={inputId}
            readOnly
            value={link.url}
            className="h-11 min-w-0 flex-1 font-mono text-xs md:h-9 md:text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <CopyButton
            label="Copy"
            showLabel
            variant="outline"
            size="default"
            className="h-11 shrink-0 text-foreground md:h-9"
            copy={() => copyText(link.url)}
          />
        </div>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-3 md:min-h-9">
        <p className="text-sm text-muted-foreground tabular-nums">
          {expired ? "This link expired." : `Expires in ${formatCountdown(remaining)}`}
        </p>
        {expired && !link.reachable ? newLink : null}
      </div>
    </div>
  );
}

const codeClassName =
  "rounded bg-muted px-1 py-0.5 font-mono text-xs wrap-anywhere text-foreground";

const TAILSCALE_DOCS_URL = "https://canopy.rielj.xyz/phone/tailscale/";

function TailscaleDocs() {
  return (
    <p>
      See{" "}
      <a
        href={TAILSCALE_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="font-medium text-foreground underline underline-offset-2"
      >
        Connect over Tailscale
      </a>{" "}
      in the docs.
    </p>
  );
}

/**
 * The code's address did not lead to this server. The server asked from its own machine, so this
 * says what it found there, not what the phone will get.
 */
function AddressWarning({
  address,
  localOrigin,
}: {
  address: PairAddressCheck;
  localOrigin: string;
}) {
  return (
    <Alert>
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>This link may not open on your phone.</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-pretty md:text-pretty">
        <p>
          Canopy tried <code className={codeClassName}>{address.origin}</code> from the computer it
          runs on.{" "}
          {address.result === "no_answer"
            ? "Nothing answered."
            : "Something answered, but it wasn't this server."}
        </p>
        <p>
          Check that the address is right and leads to{" "}
          <code className={codeClassName}>{localOrigin}</code>. To change it, set{" "}
          <code className={codeClassName}>publicUrl</code> in{" "}
          <code className={codeClassName}>~/.config/pi-canopy/config.json</code> and restart.
        </p>
        <TailscaleDocs />
      </AlertDescription>
    </Alert>
  );
}

/** `localOrigin` is where the server listens, from the mint response: what the proxy forwards to. */
function UnreachableWarning({ localOrigin }: { localOrigin: string }) {
  return (
    <Alert>
      <TriangleAlertIcon aria-hidden />
      <AlertTitle>Your phone can't reach this server yet.</AlertTitle>
      <AlertDescription className="flex flex-col gap-2 text-pretty md:text-pretty">
        <ol className="flex list-decimal flex-col gap-1.5 pl-4">
          <li>
            Run <code className={codeClassName}>tailscale serve --bg {localOrigin}</code>
          </li>
          <li>
            Set <code className={codeClassName}>publicUrl</code> in{" "}
            <code className={codeClassName}>~/.config/pi-canopy/config.json</code> and restart.
          </li>
        </ol>
        <TailscaleDocs />
      </AlertDescription>
    </Alert>
  );
}
