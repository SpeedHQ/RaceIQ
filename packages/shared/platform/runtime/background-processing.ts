/** Tells clients whether the server is doing any background processing worth a notice. */
export type BackgroundProcessingNotification = {
  type: "background-processing";
  active: boolean;
};

export function isBackgroundProcessingNotification(value: unknown): value is BackgroundProcessingNotification {
  return typeof value === "object" && value !== null && "type" in value && value.type === "background-processing"
    && "active" in value && typeof value.active === "boolean";
}
