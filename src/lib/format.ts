export const number = (n: number) => n.toLocaleString("en-US");
export const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

/** Decimal units, like the limits. */
export function bytes(n: number): string {
  if (n < 1000) return count(n, "byte");
  // What rounds up to 1,000 of a unit is 1 of the next one
  const [value, unit] = n < 999.5e3 ? [n / 1e3, "kB"] : n < 999.5e6 ? [n / 1e6, "MB"] : [n / 1e9, "GB"];
  return `${value < 10 ? value.toFixed(1).replace(".0", "") : number(Math.round(value))} ${unit}`;
}

const DAY = 86_400_000;
export const day = (date: Date | string) => new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const minute = (date: Date | string) => `${new Date(date).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** How long ago, or how long until. `now` comes from the server, so both sides write the same. */
export function ago(date: Date | string, now: number): string {
  const ms = now - new Date(date).getTime();
  const [size, future] = [Math.abs(ms), ms < 0];
  if (size < 60_000) return future ? "in a moment" : "just now";
  // What was made for 7 days a moment ago ends in 7 days, not in 6
  const whole = future ? Math.round : Math.floor;
  const [minutes, hours] = [whole(size / 60_000), whole(size / 3_600_000)];
  const [n, unit] = minutes < 60 ? [minutes, "minute"] : hours < 24 ? [hours, "hour"] : [whole(size / DAY), "day"];
  if (size > 60 * DAY && !future) return `on ${day(date)}`;
  const text = count(n, unit);
  return future ? `in ${text}` : `${text} ago`;
}
