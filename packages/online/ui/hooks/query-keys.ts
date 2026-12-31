export const queryKeys = {
  raceIqOnlineState: (accountEpoch: string | null) => ["raceiq-online", "state", accountEpoch] as const,
};
