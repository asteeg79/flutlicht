import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      email?: string | null;
      name?: string | null;
      role?: "admin" | "player";
      /** Stand der Session (ManagerDoc.sessionVersion); fehlt bei älteren Tokens. */
      sessionVersion?: number;
    };
  }
}
