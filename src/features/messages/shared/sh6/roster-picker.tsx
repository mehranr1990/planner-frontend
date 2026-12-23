"use client";

import { useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import type { Sh6Person } from "@/data/shared/sh6";

/** Roster people (actor ids) with checkboxes; the names are the server's display names. */
export function RosterPicker({ people, picked, onChange, disabled }: { people: readonly Sh6Person[]; picked: readonly string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  const t = useTranslations("SharedSh6.create");
  return (
    <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-2xl bg-subtle p-2">
      {people.map((person) => (
        <li key={person.actorId}>
          <label className="flex items-center gap-2 rounded-xl p-1.5 text-sm">
            <Checkbox
              disabled={disabled}
              checked={picked.includes(person.actorId)}
              onCheckedChange={(on) => onChange(on === true ? [...picked, person.actorId] : picked.filter((id) => id !== person.actorId))}
            />
            <bdi>{person.name || t("unnamed")}</bdi>
          </label>
        </li>
      ))}
    </ul>
  );
}
