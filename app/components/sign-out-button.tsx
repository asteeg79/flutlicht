"use client";

import { cleanUpDevice } from "@/lib/sign-out-cleanup";

/** Räumt erst den Browser auf, dann meldet die Server Action ab. */
export function SignOutButton({
  action,
}: Readonly<{ action: () => Promise<void> }>) {
  return (
    <form
      action={async () => {
        await cleanUpDevice();
        await action();
      }}
      className="mb-2.5"
    >
      <button
        type="submit"
        className="h-[50px] w-full border-2 border-text font-display text-xl font-black uppercase"
      >
        Abmelden
      </button>
    </form>
  );
}
