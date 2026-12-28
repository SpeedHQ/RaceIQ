type MaintenanceLock = <T>(operation: () => Promise<T>) => Promise<T>;

let maintenanceQueue = Promise.resolve();
let parentLock: MaintenanceLock | null = null;

/** The live worker shares the main thread's lock instead of using its own. */
export function setParentMaintenanceLock(lock: MaintenanceLock): void {
  parentLock = lock;
}

export function withSessionCaptureMaintenanceLock<T>(
  operation: () => Promise<T>,
): Promise<T> {
  if (parentLock) return parentLock(operation);
  const previous = maintenanceQueue;
  let release!: () => void;
  maintenanceQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  return previous.then(operation).finally(release);
}
