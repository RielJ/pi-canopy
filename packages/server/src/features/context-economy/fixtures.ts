/** Command outputs for the context-economy tests. Deterministic: no clock, no randomness. */

function hash(i: number): string {
  return i.toString(16).padStart(8, "0").repeat(5);
}

/** The line inside a commit body that `git log`'s filter drops and the failure guard must keep. */
export const GIT_LOG_FAILURE_LINE = "The old parser hit a fatal error on empty input.";

/** `git log` in the default format: `commits` commits with bodies; commit 3's body holds `GIT_LOG_FAILURE_LINE`. */
export function gitLogOutput(commits = 60): string {
  const blocks: string[] = [];
  for (let i = 0; i < commits; i++) {
    blocks.push(
      [
        `commit ${hash(i + 1)}`,
        "Author: Ada Lovelace <ada@example.com>",
        `Date:   Mon Nov ${(i % 28) + 1} 10:00:00 2026 +0000`,
        "",
        `    Change ${i}: tidy module ${i}`,
        "",
        `    Body line explaining change ${i} in more words than the subject does.`,
        ...(i === 3 ? [`    ${GIT_LOG_FAILURE_LINE}`] : []),
        "",
      ].join("\n"),
    );
  }
  return blocks.join("\n");
}

/** A fully passing vitest run with `files` test files. */
export function vitestPassingOutput(files = 40): string {
  const lines = [" RUN  v4.1.0 /repo", ""];
  for (let i = 0; i < files; i++) lines.push(` ✓ src/module-${i}.test.ts (3 tests) ${i + 2}ms`);
  lines.push(
    "",
    ` Test Files  ${files} passed (${files})`,
    `      Tests  ${files * 3} passed (${files * 3})`,
    "   Start at  10:00:00",
    "   Duration  1.20s",
  );
  return lines.join("\n");
}

/** A failing vitest run: the filter must leave it whole. */
export function vitestFailingOutput(files = 40): string {
  const lines = [" RUN  v4.1.0 /repo", ""];
  for (let i = 0; i < files; i++) lines.push(` ✓ src/module-${i}.test.ts (3 tests) ${i + 2}ms`);
  lines.push(
    " × src/parser.test.ts > parses empty input",
    "   AssertionError: expected undefined to equal ''",
    "",
    ` Test Files  1 failed | ${files} passed (${files + 1})`,
    `      Tests  1 failed | ${files * 3} passed (${files * 3 + 1})`,
  );
  return lines.join("\n");
}

/** The secret value in `envOutput`; it must never reach the model or the blob store. */
export const ENV_SECRET = "sk-live-0123456789abcdef0123456789abcdef";

/** `env` output with one secret among plain variables. */
export function envOutput(): string {
  const lines = [`OPENAI_API_KEY=${ENV_SECRET}`];
  for (let i = 0; i < 30; i++) lines.push(`PLAIN_VAR_${i}=${"value-".repeat(12)}${i}`);
  return lines.join("\n");
}
