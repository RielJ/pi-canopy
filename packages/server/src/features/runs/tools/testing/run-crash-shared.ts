/** The configured "wait" command of run-crash.test.ts: appends its pid to `logPath`, then sleeps. */
export function waitArgv(logPath: string): [string, ...string[]] {
  return ["sh", "-c", `echo $$ >> '${logPath}'; exec sleep 60`];
}
