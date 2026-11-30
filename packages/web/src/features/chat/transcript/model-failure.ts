/**
 * The sentence a failed reply shows. pi-ai throws `Provider is not configured: <provider>` when pi has
 * no credentials for the model's provider (`Models.applyAuth`), so that one names the login command.
 */
const NOT_CONFIGURED = /^Provider is not configured: (\S+)$/;

export function modelFailureText(errorMessage: string | undefined): string {
  const detail = errorMessage?.trim() ?? "";
  const provider = NOT_CONFIGURED.exec(detail)?.[1];
  if (provider !== undefined) {
    return (
      `pi is not logged in to ${provider}. Run \`pi auth login ${provider}\` on the machine ` +
      "running pi-canopy, then retry."
    );
  }
  return `The model request failed. ${detail}`.trim();
}
