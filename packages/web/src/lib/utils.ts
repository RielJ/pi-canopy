import { createCn } from "cn/config";

/**
 * Class-name merging that knows the app's own font sizes (`--text-*` in `app/index.css`). An
 * unregistered `text-small` merges as a colour, so `cn("text-small", "text-foreground")` would
 * drop it. Add each new size token here; `utils.test.ts` fails until you do.
 */
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: ["small", "micro"] }] } },
});
