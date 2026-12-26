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
 * directory. Its administrators may do everything here; everyone else only what this
 * app's props in Chancela give them: `readAll` and `writeAll`. How to set it up is in LEIAME.md.
 *
 *   chancela.ts     the only file that talks to Chancela
 *   auth.ts         who is making a request (cookie or API token)
 *   board.ts        columns, tasks, comments, who can be put in charge
 *   label.ts        the brand, read from public/label/
 *   pages.ts        HTML with security headers; `/` is also the sign-in
 */
export default function main({ server, databases, secrets, http }: Deps) {
  const ctx: Ctx = { db: openDb(databases), secrets, http };
  authRoutes(server, ctx);
  boardRoutes(server, ctx);
  pageRoutes(server, ctx);
  server.route("*", "/api/*", () => fail(404, "NOT_FOUND", "Rota não encontrada."));
}
