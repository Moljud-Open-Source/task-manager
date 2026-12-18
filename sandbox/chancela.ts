import type { Ctx } from "./http.ts";
import { PUBLIC_ORIGIN, publicOrigin } from "./http.ts";

// The only file that talks to Chancela, the organization's user directory.
// This app keeps no accounts, passwords or sessions of its own: on every
// request it asks Chancela who the person is and reads the prop `role` and the
// three flags of this app (`tasks.readAll`, `tasks.editAll`, `tasks.complete`).
// Nothing else is read, and nothing is ever written there.
//
// Two secrets configure it (see docs/setup.md):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel

/** The values of the prop `role`. Anything else means no access. */
export type Role = "administrator" | "employee" | "visitor";

/**
 * What a person may do here. Everyone with access sees the board and exports it.
 * - edit: create, edit, move, complete, comment, archive and duplicate tasks;
 * - complete: complete a task (move it to the last column);
 * - assignable: may be put in charge of a task;
 * - admin: also delete tasks, manage the columns and import.
 */
export type Can = { edit: boolean; complete: boolean; assignable: boolean; admin: boolean };

/**
 * `role` is null for someone Chancela knows but who has no valid `role` prop; `can` is
 * null when there is no access here (no valid role, or no flag of this app).
 */
export type Identity = { email: string; role: Role | null; can: Can | null };

/**
 * Why Chancela could not answer:
 * - NOT_CONFIGURED: a secret is missing or CHANCELA_URL is not an address;
 * - REFUSED: Chancela answered and said no (see `Refusal` for what it refused);
 * - UNAVAILABLE: it did not answer, or answered something unexpected.
 */
export type Trouble = "NOT_CONFIGURED" | "REFUSED" | "UNAVAILABLE";

/**
 * What exactly Chancela refused:
 * - CREDENTIAL: the credential is not of any app there (wrong, rotated, or the app was deleted);
 * - SITE: the credential is fine, but this app's address is not among the app's sites;
 * - NO_SITE: the credential is fine, but the app has no site at all.
 */
export type Refusal = "CREDENTIAL" | "SITE" | "NO_SITE";

export class ChancelaError extends Error {
  readonly trouble: Trouble;
  /** Set when `trouble` is REFUSED. */
  readonly refusal: Refusal | null;
  constructor(trouble: Trouble, detail = "", refusal: Refusal | null = null) {
    super(`Chancela: ${trouble}${detail ? ` (${detail})` : ""}`);
    this.trouble = trouble;
    this.refusal = refusal;
  }
}

/**
 * The prop `role` and the flags of this app in Chancela (see docs/setup.md).
 * A flag is a flat prop: the dot does not nest. Only the boolean `true` grants it.
 */
export const ROLE_PROP = "role";
export const FLAGS = { readAll: "tasks.readAll", editAll: "tasks.editAll", complete: "tasks.complete" } as const;
/**
 * Each accepted value of `role` and the role it means. The Portuguese values come from
 * the first installations of this app and keep working, so a directory that already
 * uses them needs no change.
 */
const ROLES: Record<string, Role> = {
  administrator: "administrator", employee: "employee", visitor: "visitor",
  administrador: "administrator", funcionario: "employee", visitante: "visitor",
};

const propsOf = (props: unknown): Record<string, unknown> =>
  typeof props === "object" && props !== null && !Array.isArray(props) ? (props as Record<string, unknown>) : {};

export function roleOf(props: unknown): Role | null {
  const value = Object.hasOwn(propsOf(props), ROLE_PROP) ? propsOf(props)[ROLE_PROP] : undefined;
  return typeof value === "string" && Object.hasOwn(ROLES, value) ? ROLES[value] : null;
}

/**
 * What the props allow here, or null for no access.
 * - `administrator` may do everything; their flags are ignored;
 * - `employee` and `visitor` may only what the flags of this app give: `tasks.readAll`
 *   sees the board; `tasks.editAll` also creates, edits, moves, completes, comments, archives
 *   and duplicates; `tasks.complete` also completes and may be put in charge of a task.
 *   Every flag includes `tasks.readAll`; no flag includes another one. Without a flag, no access.
 */
export function canOf(props: unknown): Can | null {
  const role = roleOf(props);
  if (role === null) return null;
  if (role === "administrator") return { edit: true, complete: true, assignable: true, admin: true };
  const all = propsOf(props);
  const flag = (name: string) => Object.hasOwn(all, name) && all[name] === true;
  const edit = flag(FLAGS.editAll), complete = flag(FLAGS.complete);
  if (!edit && !complete && !flag(FLAGS.readAll)) return null;
  return { edit, complete: edit || complete, assignable: complete, admin: false };
}

/** The address of Chancela (no trailing slash), or null while it is not configured. Never throws. */
export function chancelaUrl(ctx: Ctx): string | null {
  try {
    const url = new URL(ctx.secrets.get("CHANCELA_URL").trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    return url.protocol === "https:" || (url.protocol === "http:" && local) ? url.origin : null;
  } catch {
    return null;
  }
}

function credential(ctx: Ctx): string | null {
  try {
    const key = ctx.secrets.get("CHANCELA_API_KEY").trim();
    return /^chk_[A-Za-z0-9_-]{20,100}$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/** The names of the secrets that are missing or not in the expected form (never a value). */
export function configProblems(ctx: Ctx): string[] {
  return [
    ...(chancelaUrl(ctx) ? [] : ["CHANCELA_URL"]),
    ...(credential(ctx) ? [] : ["CHANCELA_API_KEY"]),
    ...(publicOrigin(ctx.secrets) === null ? [PUBLIC_ORIGIN] : []), // optional: a problem only when set to something that is not a site
  ];
}

type Answer = { status: number; data: Record<string, unknown> };

async function call(ctx: Ctx, method: "GET" | "POST", path: string, body?: unknown): Promise<Answer> {
  const base = chancelaUrl(ctx);
  const key = credential(ctx);
  if (!base || !key || configProblems(ctx).length > 0) throw new ChancelaError("NOT_CONFIGURED");
  let response: Response;
  try {
    response = await ctx.http.fetch(`${base}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ChancelaError("UNAVAILABLE", "no answer");
  }
  if (response.status === 401) throw new ChancelaError("REFUSED", "credential not accepted", "CREDENTIAL");
  const data: unknown = await response.json().catch(() => null);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new ChancelaError("UNAVAILABLE", `status ${response.status}`);
  return { status: response.status, data: data as Record<string, unknown> };
}

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function identity(data: Record<string, unknown>): Identity {
  const email = text(data.email);
  if (!email) throw new ChancelaError("UNAVAILABLE", "answer without e-mail");
  return { email: email.toLowerCase(), role: roleOf(data.props), can: canOf(data.props) };
}

/**
 * What Chancela says about a browser: who is signed in, or where to send them.
 * - `who` is the person, or null when the token opens nothing;
 * - `next` is the address to send the browser to (Chancela's sign-in, or back
 *   here after a code was traded), or null when there is nothing to do;
 * - `setCookie` comes when a one-time code was traded for this app's own token.
 */
export type Session = { who: Identity | null; next: string | null; setCookie: string | null };

/** `token` is this app's own cookie or the one-time code that just arrived; `returnUrl` is where the person is. */
export async function resolveSession(ctx: Ctx, token: string | null, returnUrl?: string): Promise<Session> {
  const { status, data } = await call(ctx, "POST", "/sessions/resolve", { token, ...(returnUrl ? { return_url: returnUrl } : {}) });
  // 422: this address is not among the app's sites in Chancela. A setup problem, like a wrong credential.
  if (status === 422) throw new ChancelaError("REFUSED", "site not registered", "SITE");
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return { who: data.valid === true ? identity(data) : null, next: text(data.next), setCookie: text(data.set_cookie) };
}

/** Who holds a personal API token (`cht_…`) made in Chancela for this app, or null. */
export async function resolveApiToken(ctx: Ctx, token: string): Promise<Identity | null> {
  const { status, data } = await call(ctx, "POST", "/tokens/resolve", { token });
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return data.valid === true ? identity(data) : null;
}

const MAX_PAGES = 20; // 2,000 users: far below the 50 outbound calls a request may make

/**
 * Everyone in Chancela who can be put in charge of a task: active, and `administrator` or
 * with `tasks.complete`. `admin` tells the two apart on the screen.
 * Null when this app was not given the power "list users" there.
 */
export async function listPeople(ctx: Ctx): Promise<{ email: string; admin: boolean }[] | null> {
  const people: { email: string; admin: boolean }[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { status, data }: Answer = await call(ctx, "GET", `/users?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (status === 403) return null;
    if (status !== 200 || !Array.isArray(data.users)) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
    for (const user of data.users as Record<string, unknown>[]) {
      const email = text(user?.email);
      const can = canOf(user?.props);
      if (email && can?.assignable && user.active === true) people.push({ email: email.toLowerCase(), admin: can.admin });
    }
    cursor = text(data.next_cursor);
    if (!cursor) break;
  }
  return people;
}
