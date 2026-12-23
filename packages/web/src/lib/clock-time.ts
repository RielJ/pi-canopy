/** Built once: constructing an `Intl.DateTimeFormat` is costly and the options never change. */
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** The time of day the user's locale writes, such as "14:03". */
export const clockTime = (at: number | Date): string => TIME.format(at);
