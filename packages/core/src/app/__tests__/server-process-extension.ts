/**
 * The model of `server-process.ts`, loaded by real pi hosts. A prompt that contains
 * {@link COMMAND_PROMPT} runs a script (`command.sh`, from `server-process.ts`) that lasts until the
 * test writes `$SERVER_PROCESS_DIR/finish`, then files a task, then answers {@link COMMAND_REPLY}. Any other
 * prompt gets {@link PLAIN_REPLY}. Each request of the command prompt adds a line to `requests`.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedProvider } from "@pi-canopy/host/testing/scripted-provider";

export const COMMAND_PROMPT = "Run the long command";
export const COMMAND_OUTPUT = "LONG COMMAND OUTPUT";
export const COMMAND_REPLY = "The command finished and the task is filed.";
export const PLAIN_REPLY = "Hello from the script.";
export const FILED_TITLE = "Filed while the server was away";

/**
 * Counts its runs in `runs`, so a command that started again shows. It is a file, because a session
 * may not run a command that plainly writes before the user chose where to build.
 */
export const COMMAND_SCRIPT = `echo run >> "$SERVER_PROCESS_DIR/runs"
until [ -e "$SERVER_PROCESS_DIR/finish" ]; do sleep 0.05; done
echo "${COMMAND_OUTPUT}"`;

const provider = new ScriptedProvider();
provider.fallback = ({ lastUserText, answersSinceUser }) => {
  if (!lastUserText.includes(COMMAND_PROMPT)) return { kind: "text", text: PLAIN_REPLY };
  const dir = process.env["SERVER_PROCESS_DIR"];
  if (dir === undefined) return { kind: "error", message: "SERVER_PROCESS_DIR is not set" };
  appendFileSync(join(dir, "requests"), `${answersSinceUser}\n`);
  switch (answersSinceUser) {
    case 0:
      return {
        kind: "tools",
        calls: [{ name: "bash", arguments: { command: 'sh "$SERVER_PROCESS_DIR/command.sh"' } }],
      };
    case 1:
      return {
        kind: "tools",
        calls: [
          {
            name: "file_task",
            arguments: { title: FILED_TITLE, body: "Found on the way.", kind: "bug" },
          },
        ],
      };
    default:
      return { kind: "text", text: COMMAND_REPLY };
  }
};

export default provider.factory;
