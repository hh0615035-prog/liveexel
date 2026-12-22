import { parseWebEnv, type WebEnv } from '@livetables/contracts';

/**
 * Browser configuration, validated once when the app starts. Only VITE_PUBLIC_* variables exist
 * here (see `envPrefix` in vite.config.ts); anything else stops the app with a clear error.
 */
export const webEnv: WebEnv = parseWebEnv(import.meta.env);
