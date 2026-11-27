export function createPayPerProofServer(options?: { persistToDisk?: boolean; forceDemoMode?: boolean }): {
  listen(port: number, host: string, cb: () => void): void;
  address(): { port: number } | string | null;
  close(cb: () => void): void;
};
