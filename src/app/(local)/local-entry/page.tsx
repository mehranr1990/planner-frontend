import { LocalEntryDynamic } from "@/local/boot/local-entry-dynamic";

// The one static entry of the local tree. next.config.ts rewrites /local/** (and, with
// NEXT_PUBLIC_LOCAL_TAKEOVER=1, /personal/** and /projects/**) to it; the client route table picks the screen.
export default function LocalEntryPage() {
  return <LocalEntryDynamic />;
}
