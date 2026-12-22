import packageJson from "../../package.json" with { type: "json" };

/** The core server's version, answered by `GET /healthz`. */
export const version: string = packageJson.version;
