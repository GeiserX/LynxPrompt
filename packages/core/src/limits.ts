import spec from "../../../spec/limits.json";

export type Limit = keyof typeof spec.limits;

/** Every number of limits.json by its key. */
export const LIMITS = Object.fromEntries(Object.entries(spec.limits).map(([key, l]) => [key, l.value])) as Record<Limit, number>;
