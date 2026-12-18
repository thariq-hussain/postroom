import type { Adapter } from "./types.js";

/** Manual sources hold items added by hand; there is nothing to fetch. */
export const manualAdapter: Adapter = async () => [];
