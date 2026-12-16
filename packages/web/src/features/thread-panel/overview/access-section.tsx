import type { ThreadAccess } from "@pi-canopy/shared/contract/side-panel/side-panel";
import { Link } from "@tanstack/react-router";
import { TerminalIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Fold } from "./fold";
import { Tag } from "./skills-section";

const SETTINGS_LINK =
  "mt-2.5 inline-block text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline";

function Code({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[11.5px] text-foreground">{children}</code>;
}

/** One rule of the shell: what it covers on the left, the rule on the right. */
function Rule({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

function ShellBody({ run }: { run: "build" | "discuss" }) {
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {run === "build"
          ? "Runs any command in its own worktree. There is no allowlist."
          : "Runs any command in its own worktree, made on its first edit. There is no allowlist."}
      </p>
      <dl className="mt-2.5 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-1.5 text-xs">
        <Rule label="Tools">
          <Code>bash</Code>, <Code>write</Code>, <Code>edit</Code>
        </Rule>
        <Rule label="Asks first">
          Remote, worktree and branch changes; writes outside the worktree
        </Rule>
        <Rule label="Tests">
          Heavy runs go through <Code>run_check</Code>
        </Rule>
        <Rule label="Never">
          <Code>git push</Code>
        </Rule>
      </dl>
    </>
  );
}

function CommandList({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section aria-label={heading} className="mt-2.5 first:mt-0">
      <h3 className="mb-1 text-[11px] text-muted-foreground">{heading}</h3>
      <ul className="flex flex-col gap-1">{children}</ul>
    </section>
  );
}

function AllowlistBody({
  projectId,
  access,
}: {
  projectId: string;
  access: Extract<ThreadAccess, { kind: "allowlist" }>;
}) {
  const { repo, saved } = access;
  return (
    <>
      {repo.length === 0 && saved.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          None. Every command asks first; Always allow on an approval card saves one.
        </p>
      ) : (
        <>
          {repo.length === 0 ? null : (
            <CommandList heading="Repo scripts">
              {repo.map((command) => (
                <li key={command.name} className="flex items-baseline gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                    {command.argv.join(" ")}
                  </span>
                  {command.extraArgs === "append" ? <Tag>+ args</Tag> : null}
                </li>
              ))}
            </CommandList>
          )}
          {saved.length === 0 ? null : (
            <CommandList heading="Saved">
              {saved.map((argv) => (
                <li
                  key={JSON.stringify(argv)}
                  className="font-mono text-[11.5px] wrap-anywhere text-foreground"
                >
                  {argv.join(" ")}
                </li>
              ))}
            </CommandList>
          )}
          <p className="mt-2.5 text-xs text-muted-foreground">Any other command asks first.</p>
        </>
      )}
      <Link
        to="/p/$projectId/settings"
        params={{ projectId }}
        hash="allowed-commands"
        className={SETTINGS_LINK}
      >
        Edit saved commands
      </Link>
    </>
  );
}

/**
 * What this thread's agent may run. A Build node, or a Discuss node that edits, has a shell in its
 * own worktree under the Build guard; other Discuss nodes have the `run` tool's allowlist: the
 * repo's scripts plus the project's saved commands. A thread with no repository shows nothing.
 */
export function AccessSection({
  projectId,
  threadId,
  access,
}: {
  projectId: string;
  threadId: string;
  access: ThreadAccess;
}) {
  switch (access.kind) {
    case "none":
      return null;
    case "shell":
      return (
        <Fold
          fold="commands"
          threadId={threadId}
          icon={TerminalIcon}
          title="Commands"
          summary="Shell"
        >
          <ShellBody run={access.run} />
        </Fold>
      );
    case "allowlist":
      return (
        <Fold
          fold="commands"
          threadId={threadId}
          icon={TerminalIcon}
          title="Commands"
          summary={`${access.repo.length + access.saved.length} allowed`}
        >
          <AllowlistBody projectId={projectId} access={access} />
        </Fold>
      );
  }
}
