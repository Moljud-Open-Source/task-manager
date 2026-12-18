import type { Deps } from "../deps/index.ts";
import { authRoutes } from "./auth.ts";
import { boardRoutes } from "./board.ts";
import { openDb } from "./db.ts";
import type { Ctx } from "./http.ts";
import { fail } from "./http.ts";
import { pageRoutes } from "./pages.ts";

/**
 * Task Manager: the team's task board.
 *
 * It keeps no users of its own. People sign in at Chancela, the organization's user
 * directory, and props there decide what they may do here: `role` (administrator,
 * employee, visitor) and the flags of this app (`tasks.readAll`, `tasks.editAll`,
 * `tasks.complete`). How to set it up is in docs/setup.md.
 *
 *   chancela.ts     the only file that talks to Chancela
 *   auth.ts         who is making a request (cookie or API token)
 *   board.ts        columns, tasks, comments, who can be put in charge
 *   pages.ts        HTML with security headers; `/` is also the sign-in
 *   label.ts        the brand, read from public/label/
 */
export default function main({ server, databases, secrets, http }: Deps) {
  const ctx: Ctx = { db: openDb(databases), secrets, http };
  authRoutes(server, ctx);
  boardRoutes(server, ctx);
  pageRoutes(server, ctx);
  server.route("*", "/api/*", () => fail(404, "NOT_FOUND", "Route not found."));
}
