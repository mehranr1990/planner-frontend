"use client";

// Gives real screens (written against next/navigation) a router that stays inside the local tree.
// useRouter/usePathname/useSearchParams/useParams read these contexts, so overriding them is the only seam:
// push/replace/back are history operations, pathname is the LOGICAL path (/personal/tasks), refresh and
// prefetch are no-ops (nothing server-side exists to refresh). next/link reads the same context only as a
// truthy flag and bails out of its own navigation on a defaultPrevented click (see navigation.ts).
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  NavigationPromisesContext,
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useMemo, type ReactNode } from "react";
import { localBack, localForward, localNavigate } from "./navigation";

const noop = () => undefined;

export const localRouter: AppRouterInstance = {
  back: localBack,
  forward: localForward,
  refresh: noop,
  push: (href) => localNavigate(href),
  replace: (href) => localNavigate(href, { replace: true }),
  prefetch: noop,
  bfcacheId: "_b_0_",
};

export interface ScopeLocation {
  pathname: string;
  search: string;
}

/** Installs the router once (outermost) and/or scopes the pathname and query a subtree sees. */
export function LocalNavigationScope({
  location,
  params,
  children,
}: {
  location: ScopeLocation;
  params?: Record<string, string>;
  children: ReactNode;
}) {
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const pathParams = useMemo(() => params ?? {}, [params]);
  return (
    <AppRouterContext.Provider value={localRouter}>
      {/* null: dev-only instrumented promises carry the REAL Next router's pathname */}
      <NavigationPromisesContext.Provider value={null}>
        <PathnameContext.Provider value={location.pathname}>
          <SearchParamsContext.Provider value={searchParams}>
            <PathParamsContext.Provider value={pathParams}>{children}</PathParamsContext.Provider>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </NavigationPromisesContext.Provider>
    </AppRouterContext.Provider>
  );
}
