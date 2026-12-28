/*
 * SETTINGS (language, calendar), FOCUS_SETTINGS and, as one CLIENT_RECORD per section, every other app setting.
 * Both live in browser storage, not in the profile database, so no
 * outbox row ever names them: `prepare` compares storage with the last agreed state each cycle. The time zone has no
 * local setting, and the account's first day of the week is handled by `week-start.ts` (it stays Saturday). The lock
 * switches travel; a PIN or biometric key has no place in any record.
 */
import { PLANNER_KEY, PREFS_KEY, safeLocalStorage } from "../../boot/prefs";
import { DEFAULT_PLANNER_SETTINGS, cyclesBeforeLongBreakOptions, focusMinuteOptions, longBreakMinuteOptions, parsePlannerSettings, shortBreakMinuteOptions, type PlannerSettings } from "@/features/planner-settings/planner-settings";
import { defaultPreferences, parsePreferences, preferencesForLocale } from "@/features/preferences/preferences-store";
import { isLocale } from "@/lib/locale/config";
import { getDirection } from "@/lib/locale/direction";
import { blankRecord } from "../records";
import { same } from "../merge";
import { recordsTable } from "../tables";
import type { AdapterCtx, AnyAdapter, Command, EntityAdapter, Fields } from "../types";
import type { RecordKind } from "./client-record";
import { agreedOnly, known } from "./client-record-b";
import { joinKey } from "../ctx";

export type SettingsStorage = Pick<Storage, "getItem" | "setItem">;

const ACCOUNT = "account";
const FOCUS = "focus";

function stored(storage: SettingsStorage | null, key: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(storage?.getItem(key) ?? "null") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Storage, then the open screens (their stores listen on these channels, as for another tab). */
function save(storage: SettingsStorage | null, key: string, channel: string, value: unknown): void {
  storage?.setItem(key, JSON.stringify(value));
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  const to = new BroadcastChannel(channel);
  to.postMessage(value);
  to.close();
}

const recordOf = (ctx: AdapterCtx, type: string, localId: string) => recordsTable(ctx.db).where("localKey").equals(joinKey(type, localId)).first();

/** Plans the record when storage no longer says what was last agreed. */
async function notice<F extends Fields>(ctx: AdapterCtx, adapter: EntityAdapter<F>, localId: string): Promise<void> {
  await ctx.db.transaction("rw", ["syncRecords", "syncIds", "syncOps"].map((name) => ctx.db.table(name)), async () => {
    const local = await adapter.read(ctx, localId);
    if (!local?.fields) return;
    const found = await recordOf(ctx, adapter.type, localId);
    if (found && (found.blocked || same(local.fields, found.base))) return;
    const record = found ?? blankRecord(adapter.type, await ctx.serverId(adapter.type, localId), localId);
    await recordsTable(ctx.db).put({ ...record, planned: 1 });
  });
}

type AccountFields = { locale: string; calendar: string };

export function createSettingsAdapters(options: { settings?: SettingsStorage | null }): AnyAdapter[] {
  const storage = () => (options.settings === undefined ? safeLocalStorage() : options.settings);
  const prefs = (): AccountFields | null => {
    const raw = stored(storage(), PREFS_KEY);
    if (!raw) return null;
    const { locale, calendar } = parsePreferences(raw);
    return { locale, calendar };
  };

  const account: EntityAdapter<AccountFields> = {
    type: "SETTINGS",
    order: 5,
    space: "personal",
    tables: ["syncRecords"],
    important: ["locale", "calendar"],
    text: [],
    outbox: {},
    prepare: (ctx) => notice(ctx, account, ACCOUNT),
    listLocal: async () => (prefs() ? [ACCOUNT] : []),
    async read(ctx) {
      const fields = prefs();
      if (fields) return { fields };
      const base = (await recordOf(ctx, "SETTINGS", ACCOUNT))?.base as AccountFields | null | undefined;
      return base ? { fields: base } : null;
    },
    localIdOf: () => ACCOUNT,
    // Only a row nobody ever wrote is known to hold no choice. A later revision may come from the week start or the
    // time zone alone, so this device's values never give way silently: a difference is put to the person.
    untouched: (rev) => rev <= 1,
    toFields(_ctx, data) {
      const server = data as { locale: string; preferredCalendar: string };
      return { locale: server.locale.split(/[-_]/)[0]!.toLowerCase(), calendar: server.preferredCalendar.toLowerCase() };
    },
    command(_ctx, { desired, server, serverData }): Command | null {
      if (!desired) return null;
      const set: Record<string, unknown> = {};
      const previous: Record<string, unknown> = {};
      const theirs = serverData as { locale?: string; preferredCalendar?: string } | null;
      if (desired.locale !== server?.locale) {
        set.locale = desired.locale;
        if (theirs) previous.locale = theirs.locale;
      }
      if (desired.calendar !== server?.calendar) {
        set.preferredCalendar = desired.calendar.toUpperCase();
        if (theirs) previous.preferredCalendar = theirs.preferredCalendar;
      }
      if (!Object.keys(set).length) return null;
      // One per account, named by the server. A row it has not made yet starts at revision 1.
      return { operation: "SETTINGS_PATCH", resourceId: null, ...(server ? {} : { baseRevision: 1 }), body: { set, ...(Object.keys(previous).length ? { previous } : {}) } };
    },
    async write(ctx, { fields }) {
      const raw = stored(storage(), PREFS_KEY);
      // The default of a never-edited account is nobody's choice.
      const rev = (await recordOf(ctx, "SETTINGS", ACCOUNT))?.shadow?.rev;
      if (!raw && rev !== undefined && rev <= 1) return;
      if (same(prefs(), fields)) return;
      const locale = isLocale(fields.locale) ? fields.locale : parsePreferences(raw).locale;
      const base = raw ? parsePreferences(raw) : { ...preferencesForLocale(locale), currency: defaultPreferences.currency };
      const calendar = fields.calendar === "jalali" || fields.calendar === "gregorian" ? fields.calendar : base.calendar;
      save(storage(), PREFS_KEY, "mp-preferences", { ...base, locale, direction: getDirection(locale), calendar });
    },
    async remove() {},
  };

  type FocusFields = PlannerSettings["focus"];
  const limited = { focusMinutes: focusMinuteOptions, shortBreakMinutes: shortBreakMinuteOptions, longBreakMinutes: longBreakMinuteOptions, cyclesBeforeLongBreak: cyclesBeforeLongBreakOptions } as const;
  const local = (): FocusFields | null => {
    const raw = stored(storage(), PLANNER_KEY);
    return raw ? { ...parsePlannerSettings(raw).focus } : null;
  };

  const focus: EntityAdapter<FocusFields> = {
    type: "FOCUS_SETTINGS",
    order: 6,
    space: "personal",
    tables: ["syncRecords"],
    important: ["focusMinutes", "shortBreakMinutes", "longBreakMinutes", "cyclesBeforeLongBreak", "autoStartNext", "dailyGoalMinutes"],
    text: [],
    outbox: {},
    prepare: (ctx) => notice(ctx, focus, FOCUS),
    listLocal: async () => (local() && !same(local(), DEFAULT_PLANNER_SETTINGS.focus) ? [FOCUS] : []),
    async read(ctx) {
      const base = (await recordOf(ctx, "FOCUS_SETTINGS", FOCUS))?.base as FocusFields | null | undefined;
      const mine = local();
      // Untouched defaults are no choice of this person until the account has one.
      if (!mine || (!base && same(mine, DEFAULT_PLANNER_SETTINGS.focus))) return base ? { fields: base } : null;
      // A length the server has and this app can not offer reads here as the default: keep the server's.
      if (base)
        for (const [key, allowed] of Object.entries(limited) as [keyof typeof limited, readonly number[]][])
          if (!allowed.includes(base[key]) && mine[key] === DEFAULT_PLANNER_SETTINGS.focus[key]) (mine as Record<string, unknown>)[key] = base[key];
      return { fields: mine };
    },
    localIdOf: () => FOCUS,
    toFields(_ctx, data) {
      const { focusMinutes, shortBreakMinutes, longBreakMinutes, cyclesBeforeLongBreak, autoStartNext, dailyGoalMinutes } = data as FocusFields;
      return { focusMinutes, shortBreakMinutes, longBreakMinutes, cyclesBeforeLongBreak, autoStartNext, dailyGoalMinutes };
    },
    command: (_ctx, { desired, server }): Command | null =>
      !desired || (server && same(desired, server)) ? null : { operation: "FOCUS_SETTINGS_SET", resourceId: null, body: desired },
    async write(_ctx, { fields }) {
      if (same(local(), fields)) return;
      const settings = parsePlannerSettings(stored(storage(), PLANNER_KEY) ?? DEFAULT_PLANNER_SETTINGS);
      save(storage(), PLANNER_KEY, "mp-planner", parsePlannerSettings({ ...settings, focus: fields }));
    },
    async remove() {},
  };

  return [account, focus] as AnyAdapter[];
}

const PLANNER_SECTIONS = ["modules", "week", "workHours", "planning", "weeklyReview", "privacy", "insights"] as const;
/** Sections whose value is stored as `{ value }` on the server. */
const WRAPPED = new Set(["digits", "currency", "modules"]);

export function createSettingsKinds(options: { settings?: SettingsStorage | null }): RecordKind[] {
  const storage = () => (options.settings === undefined ? safeLocalStorage() : options.settings);

  /** The section as this device holds it, and as the app would hold it with no choice made. */
  function section(name: string): { value: unknown; initial: unknown } | null {
    if (name === "digits" || name === "currency") {
      const raw = stored(storage(), PREFS_KEY);
      if (!raw) return null;
      const prefs = parsePreferences(raw);
      return { value: prefs[name], initial: name === "currency" ? defaultPreferences.currency : preferencesForLocale(prefs.locale).digits };
    }
    const raw = stored(storage(), PLANNER_KEY);
    const key = name as (typeof PLANNER_SECTIONS)[number];
    return raw ? { value: parsePlannerSettings(raw)[key], initial: DEFAULT_PLANNER_SETTINGS[key] } : null;
  }

  /** The fields of a section are the server's value itself. */
  const shaped = (name: string, value: unknown) => (WRAPPED.has(name) ? { value } : (value as Fields));
  const kind: RecordKind = {
    kind: "SETTING",
    tables: [],
    important: ["value", "weekStartsOn", "workDays", "halfDays", "weekendDays", "start", "end", "rollover", "defaultDurationMinutes", "defaultEnergy", "weekday", "time", "journalLock", "financeLock", "protectedFocus", "estimateBuffers"],
    outbox: {},
    // A choice made on this device is never given up silently.
    pristine: async () => false,
    async keys() {
      return ["digits", "currency", ...PLANNER_SECTIONS].filter((name) => {
        const found = section(name);
        return !!found && !same(found.value, found.initial);
      });
    },
    key: async (_ctx, target) => target,
    target: async (_ctx, key) => key,
    async read(_ctx, { target, base }) {
      const found = section(target);
      if (!found || (!base && same(found.value, found.initial))) return agreedOnly(base);
      return { fields: shaped(target, found.value) };
    },
    value: (fields) => fields,
    decode: (_ctx, value) => value,
    async write(ctx, { target: name }, fields) {
      const next = WRAPPED.has(name) ? fields.value : fields;
      if (name === "digits" || name === "currency") {
        let raw = stored(storage(), PREFS_KEY);
        if (!raw) {
          // A device that stored nothing yet: the account's language first, or the other adapter would see a default.
          const theirs = await known<{ locale?: string; preferredCalendar?: string }>(ctx, "SETTINGS", ACCOUNT);
          const locale = theirs?.locale?.split(/[-_]/)[0]!.toLowerCase();
          if (!locale || !isLocale(locale)) return false;
          raw = { ...preferencesForLocale(locale), currency: defaultPreferences.currency, calendar: theirs!.preferredCalendar?.toLowerCase() };
        }
        save(storage(), PREFS_KEY, "mp-preferences", { ...parsePreferences(raw), [name]: next });
        return;
      }
      const settings = parsePlannerSettings(stored(storage(), PLANNER_KEY) ?? DEFAULT_PLANNER_SETTINGS);
      save(storage(), PLANNER_KEY, "mp-planner", parsePlannerSettings({ ...settings, [name]: next }));
    },
  };
  return [kind];
}
