import "./defaults"; // registers the real SW/DB-backed env for hooks used without a provider

export * from "./dirty-guard";
export { useUpdateFlow, UpdateController, type UpdateFlow, type UpdateState, type NeedsSaveItem } from "./update-flow";
export { useMultiTab, broadcast, CHANNEL_NAME, type TabMessage } from "./multi-tab";
export {
  useWriteGuard,
  assertWritable,
  getReloadRequired,
  ReloadRequiredError,
  type ReloadReason,
  type ReloadRequired,
  type WriteGuard,
} from "./write-guard";
export { useAppVersion, formatVersionLabel, type AppVersion } from "./app-version";
export { UpdateBanner, ReloadRequiredNotice, VersionBadge } from "./components";
export { UpdateEnvProvider, type UpdateEnv, type SwSnapshot, type SwStoreLike } from "./env";
export { updateMessages, type UpdateLocale } from "./messages";
