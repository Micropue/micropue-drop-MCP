export interface ResolveExpiresAtOptions {
    /** Absolute ISO-8601 date-time; null means clear the expiration. */
    expiresAt?: string | null;
    /** Relative expiration as whole days from now. */
    expiresInDays?: number;
    /** Clock override for tests. */
    now?: Date;
}
/**
 * Resolves expiry tool inputs into a normalized ISO-8601 UTC string:
 * - `expiresAt` with a date-time value → validated and normalized to UTC
 * - `expiresAt` explicitly null → null (clear the expiration)
 * - `expiresInDays` → now plus N days
 * - neither provided → undefined (leave unchanged / query only)
 */
export declare function resolveExpiresAt(options: ResolveExpiresAtOptions): string | null | undefined;
