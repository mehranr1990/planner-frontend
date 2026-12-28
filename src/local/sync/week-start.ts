/*
 * The device's week starts on Saturday. A weekly plan or review is only accepted when the account's first day of week
 * agrees, so before the first upload of one the account setting is set to Saturday (the consent screen says so).
 * A failure is not fatal: the week is then refused and shown as refused.
 */
export type SaturdayWeek = (assertAccount: () => Promise<void>) => Promise<void>;

const SATURDAY = 6;

export function createSaturdayWeek(options: { baseUrl: string; fetch?: typeof fetch }): SaturdayWeek {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const url = () => `${options.baseUrl}/api/v1/me/settings`;
  let done = false;
  return async (assertAccount) => {
    if (done) return;
    await assertAccount();
    const current = await request(url(), { credentials: "include" }).catch(() => null);
    if (!current?.ok) return;
    if (((await current.json()) as { firstDayOfWeek?: number }).firstDayOfWeek !== SATURDAY) {
      const etag = current.headers.get("ETag");
      await assertAccount();
      const changed = await request(url(), {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : {}) },
        body: JSON.stringify({ firstDayOfWeek: SATURDAY }),
      }).catch(() => null);
      if (!changed?.ok) return;
    }
    done = true;
  };
}
