import { NextResponse } from "next/server";
import { readBody, withUser } from "@/lib/api-route";
import { updateProfile } from "@/lib/accounts";
import { publicManager } from "@/lib/squad";

/** Manager-Dokument ohne Passwort-Hash (KONZEPT 8.2). */
export const GET = withUser(({ manager }) =>
  NextResponse.json(publicManager(manager)),
);

/** Eigenen Anzeige- und Teamnamen ändern. */
export const PUT = withUser(async ({ user, manager, request }) => {
  const body = await readBody(request);
  const doc = await updateProfile(user.id, body, { session: manager });
  return NextResponse.json({
    displayName: doc.displayName,
    teamName: doc.teamName,
  });
});
