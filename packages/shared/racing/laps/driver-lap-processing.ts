/** Tells clients whether the server is processing driver-profile laps in the background. */
export type DriverLapProcessingNotification = {
  type: "driver-lap-processing";
  active: boolean;
};

export function isDriverLapProcessingNotification(value: unknown): value is DriverLapProcessingNotification {
  return typeof value === "object" && value !== null && "type" in value && value.type === "driver-lap-processing"
    && "active" in value && typeof value.active === "boolean";
}
