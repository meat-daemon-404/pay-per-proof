export function createPayPerProofServer(options?: {
  persistToDisk?: boolean;
  forceDemoMode?: boolean;
  replayGuardOptions?: { ttlMs?: number; maxSkewMs?: number; maxEntries?: number; now?: () => number };
}): {
  listen(port: number, host: string, cb: () => void): void;
  address(): { port: number } | string | null;
  close(cb: () => void): void;
};
