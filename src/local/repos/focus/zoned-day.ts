/*
 * The planner day ("YYYY-MM-DD") an instant falls on in an IANA zone. Intl does the DST/offset work, so a 23 h or
 * 25 h day and a span across midnight land on the right days. Throws RangeError for an unknown zone.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

export function zonedDay(ms: number, timeZone: string): string {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}
