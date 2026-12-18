import type { Ctx } from "./http.ts";
import { PUBLIC_ORIGIN, publicOrigin } from "./http.ts";

// The only file that talks to Chancela, the organization's user directory.
// This app keeps no accounts, passwords or sessions of its own: on every
// request it asks Chancela who the person is, whether they are an administrator
// or the root there, and the two props of this app (`readAll`, `writeAll`).
// Nothing else is read; the only thing written there is this app's own schema.
//
// Two secrets configure it (see LEIAME.md, "Como configurar no Chancela"):
//   CHANCELA_URL      the address of the Chancela installation
//   CHANCELA_API_KEY  the credential (chk_…) of this app, created in Chancela's panel

/**
 * What a person may do here. Everyone with access sees the board and exports it.
 * - edit: create, edit, move, complete, comment, archive and duplicate tasks;
 * - complete: complete a task (move it to the last column);
 * - assignable: may be put in charge of a task;
 * - admin: also delete tasks, manage the columns and import.
 * `writeAll` gives edit, complete and assignable; an administrator or the root of Chancela has all four.
 */
export type Can = { edit: boolean; complete: boolean; assignable: boolean; admin: boolean };

/** `admin` is whether Chancela says the person is one of its administrators or its root; `can` is null when there is no access here. */
export type Identity = { email: string; admin: boolean; can: Can | null };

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

/** The props of this app in Chancela. The app defines them itself (see `SCHEMA`); nothing else is read. */
export const PROPS = { read: "readAll", write: "writeAll" } as const;

/**
 * The schema this app sends to Chancela when it starts (`PUT /api/v1/schema`). It is
 * the definition of this app's props: Chancela keeps it and administrators tick the
 * values, per user, in its panel. Sending the same document again changes nothing.
 */
export const SCHEMA = {
  type: "object",
  properties: {
    [PROPS.read]: { type: "boolean", default: false, description: "Vê o quadro e o exporta.", "x-chancela-selfVisible": true },
    [PROPS.write]: {
      type: "boolean", default: false, "x-chancela-selfVisible": true,
      description: "Cria, edita, move, conclui, comenta, arquiva e duplica tarefas, e pode ser responsável por uma. Inclui readAll.",
    },
  },
} as const;

/**
 * Whether Chancela's answer about a person says they administer Chancela: an
 * administrator (`admin`) or the root (`root`). Chancela says the root is also an
 * administrator, but either one is enough here. Only the boolean `true` counts.
 */
export const administers = (data: unknown): boolean =>
  typeof data === "object" && data !== null && ((data as Record<string, unknown>).admin === true || (data as Record<string, unknown>).root === true);

const propsOf = (props: unknown): Record<string, unknown> =>
  typeof props === "object" && props !== null && !Array.isArray(props) ? (props as Record<string, unknown>) : {};

/**
 * What Chancela's answer allows here, or null for no access.
 * - an administrator or the root of Chancela may do everything, whatever the props say
 *   (`admin` is `administers(answer)`);
 * - `writeAll` creates, edits, moves, completes, comments, archives and duplicates, and may be in charge;
 * - `readAll` only sees the board. Without one of them, no access.
 * A prop is a flat key of this app's own schema. Only the boolean `true` grants it.
 */
export function canOf(admin: unknown, props: unknown): Can | null {
  if (admin === true) return { edit: true, complete: true, assignable: true, admin: true };
  const all = propsOf(props);
  const flag = (name: string) => Object.hasOwn(all, name) && all[name] === true;
  if (flag(PROPS.write)) return { edit: true, complete: true, assignable: true, admin: false };
  if (flag(PROPS.read)) return { edit: false, complete: false, assignable: false, admin: false };
  return null;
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

async function call(ctx: Ctx, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Answer> {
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
  const admin = administers(data);
  return { email: email.toLowerCase(), admin, can: canOf(admin, data.props) };
}

// The schema is sent once per instance of the server, before the first question about
// a person. A failure is forgotten, so the next request tries again, and never stops
// the sign-in: without the schema, Chancela still says who the person is and whether
// they are an administrator or the root.
let schemaSent: Promise<void> | null = null;
function ensureSchema(ctx: Ctx): Promise<void> {
  schemaSent ??= call(ctx, "PUT", "/schema", SCHEMA).then(({ status }) => {
    if (status !== 200) throw new ChancelaError("UNAVAILABLE", `schema refused with status ${status}`);
  }).catch((error) => {
    schemaSent = null;
    throw error;
  });
  return schemaSent.catch(() => undefined);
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
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/sessions/resolve", { token, ...(returnUrl ? { return_url: returnUrl } : {}) });
  // 422: this address is not among the app's sites in Chancela. A setup problem, like a wrong credential.
  if (status === 422) throw new ChancelaError("REFUSED", "site not registered", "SITE");
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return { who: data.valid === true ? identity(data) : null, next: text(data.next), setCookie: text(data.set_cookie) };
}

/** Who holds a personal API token (`cht_…`) made in Chancela for this app, or null. */
export async function resolveApiToken(ctx: Ctx, token: string): Promise<Identity | null> {
  await ensureSchema(ctx);
  const { status, data } = await call(ctx, "POST", "/tokens/resolve", { token });
  if (status !== 200) throw new ChancelaError("UNAVAILABLE", `status ${status}`);
  return data.valid === true ? identity(data) : null;
}

const MAX_PAGES = 20; // 2,000 users: far below the 50 outbound calls a request may make

/**
 * Everyone in Chancela who can be put in charge of a task: active, and an administrator or
 * the root of Chancela, or with `writeAll`. `admin` tells the two apart on the screen.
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
      const can = canOf(administers(user), user?.props);
      if (email && can?.assignable && user.active === true) people.push({ email: email.toLowerCase(), admin: can.admin });
    }
    cursor = text(data.next_cursor);
    if (!cursor) break;
  }
  return people;
}
