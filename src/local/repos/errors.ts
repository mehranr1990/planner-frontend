/** A feature that has no local implementation yet. The message is safe to show in the UI. */
export class LocalUnavailableError extends Error {
  readonly feature: string;
  constructor(feature: string) {
    super(`"${feature}" is not available offline yet.`);
    this.name = "LocalUnavailableError";
    this.feature = feature;
  }
}
