"use client";

// The route-table body. The tree shape is constant, so a URL change never remounts it: only the screen
// component swaps when the matched SCREEN changes (a different task id or query string keeps it mounted).
// Drawer form: the list renders as the background (scoped to the page the drawer was opened from) and the
// drawer is a sibling above it, so opening and closing never touches the list's state.
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import enHome from "@/messages/en/home.json";
import faHome from "@/messages/fa/home.json";
import { bootMessages as m, bt } from "../boot/messages";
import { useBootLang } from "../boot/use-lang";
import { LocalErrorBoundary } from "./error-boundary";
import { getLocationSnapshot, subscribeLocation, type LocalLocation } from "./navigation";
import { LocalNavigationScope } from "./router-context";
import { NotFoundScreen, SCREENS, TaskDetailDrawerScreen } from "./screens";
import { NotAvailableNotice } from "./screens/not-available";
import { PersonalSheets } from "./screens/personal-sheets";
import { matchRoute, type RouteMatch } from "./table";
import { splitHref } from "./path";
import { useScreenInputGuard } from "./drafts";

const SERVER_SNAPSHOT: LocalLocation = { pathname: "/", search: "", hash: "", url: "/", drawer: false, from: null };

export function useLocalLocation(): LocalLocation {
  return useSyncExternalStore(subscribeLocation, getLocationSnapshot, () => SERVER_SNAPSHOT);
}

/** Replaces generateMetadata: `<page> · <app>` in the UI language. */
export function useDocumentTitle(match: RouteMatch | null) {
  const lang = useBootLang();
  const t = useTranslations("Personal");
  const key = match?.row.titleKey ?? null;
  const app = lang === "fa" ? faHome.meta.title : enHome.meta.title;
  let page: string;
  if (!match) page = bt(m.notFoundTitle, lang);
  else if (!match.row.implemented) page = key ? (t as (k: string) => string)(`pages.${key}.title`) : bt(m.notAvailableTitle, lang);
  else page = key ? (t as (k: string) => string)(`pages.${key}.title`) : app;
  useEffect(() => {
    document.title = page === app ? app : `${page} · ${app}`;
  }, [page, app]);
}

// These screens mount their own PersonalSheets (some inside their own provider); every other Personal screen gets one here.
const OWN_SHEETS = new Set<string>(["finance", "goals", "habits", "inbox"]);

function ScreenHost({ match, loc }: { match: RouteMatch | null; loc: { pathname: string; search: string } }) {
  const lang = useBootLang();
  if (!match) return <NotFoundScreen />;
  const Screen = SCREENS[match.row.screen];
  return (
    <LocalErrorBoundary
      resetKey={`${loc.pathname}${loc.search}`}
      fallback={(error, refused) =>
        refused ? (
          <NotAvailableNotice feature={error.message} />
        ) : (
          <section role="alert" className="mx-auto max-w-[560px] p-6">
            <p>{bt(m.somethingWrong, lang)}</p>
          </section>
        )
      }
    >
      <Screen params={match.params} to={match.row.to} />
      {match.row.implemented && loc.pathname.startsWith("/personal") && !OWN_SHEETS.has(match.row.screen) ? <PersonalSheets /> : null}
    </LocalErrorBoundary>
  );
}

export function LocalRouteView() {
  const loc = useLocalLocation();
  const lang = useBootLang();
  const match = useMemo(() => matchRoute(loc.pathname), [loc.pathname]);
  const background = useMemo(() => {
    if (!loc.drawer || !loc.from) return { pathname: loc.pathname, search: loc.search };
    const { path, search } = splitHref(loc.from);
    return { pathname: path, search };
  }, [loc.drawer, loc.from, loc.pathname, loc.search]);
  const backgroundMatch = useMemo(() => (loc.drawer ? matchRoute(background.pathname) : match), [loc.drawer, background.pathname, match]);

  useDocumentTitle(match);
  // Unsaved-input guard while a draft-risk screen is the visible one (create form).
  useScreenInputGuard(match?.row.draftRisk === true && !loc.drawer, `route:${match?.row.screen ?? "none"}`, bt(m.unsavedInput, lang));

  return (
    <div data-local-route={match?.row.screen ?? "not-found"} data-local-path={loc.pathname}>
      <LocalNavigationScope location={background} params={backgroundMatch?.params}>
        <ScreenHost match={backgroundMatch} loc={background} />
      </LocalNavigationScope>
      {loc.drawer && match ? (
        <LocalNavigationScope location={loc} params={match.params}>
          <LocalErrorBoundary resetKey={loc.url} fallback={() => null}>
            <TaskDetailDrawerScreen id={match.params.id} />
          </LocalErrorBoundary>
        </LocalNavigationScope>
      ) : null}
    </div>
  );
}
