import { NextResponse } from "next/server";
import { messageAll } from "@/lib/admin";
import { readBody, withAdmin } from "@/lib/api-route";

export const runtime = "nodejs";

/** Nachricht an alle als Push (KONZEPT 11). */
export const POST = withAdmin(async ({ request }) =>
  NextResponse.json(await messageAll(await readBody(request), new Date())),
);
