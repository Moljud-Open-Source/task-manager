import type { Database, Databases, SqlParam } from "../deps/databases.ts";
import type { App, Tests } from "../deps/testing.ts";
import { administers, canOf } from "./chancela.ts";
import { openDb } from "./db.ts";
import { LABEL } from "./label.ts";

// The users come from Chancela, so every test answers this app's calls to it with a
// small stand-in: who exists, which tokens open what, and whether listing is allowed.

const URL_ = "https://chancela.exemplo.com";
const KEY = "chk_madeupmadeupmadeupmadeupmadeupmadeupmade"; // made up for tests
const secrets = { CHANCELA_URL: `${URL_}/`, CHANCELA_API_KEY: KEY };
const ANA = "ana@exemplo.com";
const BIA = "bia@exemplo.com";

type Json = Record<string, any>;
type Sqlite = { exec(sql: string): void; prepare(sql: string): { all(...params: unknown[]): unknown[] } };
type Fake = {
  users: Map<string, { active: boolean; admin?: boolean; root?: boolean; props: Json }>;
  schemas: Json[]; // what the app sent to PUT /api/v1/schema
  sessions: Map<string, string>; // this app's cookie token -> e-mail
  codes: Map<string, string>; // one-time code -> e-mail
  apiTokens: Map<string, string>; // cht_… -> e-mail
  canList: boolean;
  origins: string[]; // the sites registered for this app; empty: any address is accepted
  down: boolean;
  calls: string[];
};

function answer(fake: Fake, request: Request, body: Json | null): Response {
  const url = new URL(request.url);
  fake.calls.push(`${request.method} ${url.pathname}`);
  if (fake.down) return new Response("bad gateway", { status: 502 });
  if (url.origin !== URL_) return new Response("not chancela", { status: 404 });
  if (request.headers.get("Authorization") !== `Bearer ${KEY}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
  const seen = (email: string | undefined) => {
    const user = email ? fake.users.get(email) : undefined;
    return user?.active ? { valid: true, email, expires_at: Date.now() + 3_600_000, admin: user.admin === true, root: user.root === true, props: user.props } : null;
  };
  if (url.pathname === "/api/v1/schema" && request.method === "PUT") {
    fake.schemas.push(body ?? {});
    return Response.json({ ok: true, keys: Object.keys(body?.properties ?? {}).length, created: [], updated: [], unchanged: [], removed: [], dropped: 0 });
  }
  if (url.pathname === "/api/v1/sessions/resolve") {
    const back = body?.return_url as string | undefined;
    if (back && fake.origins.length > 0 && !fake.origins.includes(new URL(back).origin)) return Response.json({ error: { code: "return_url_not_allowed" } }, { status: 422 });
    const login = back ? `${URL_}/auth/app/start?app=app_board&return=${encodeURIComponent(back)}` : null;
    const token = body?.token as string | null;
    const byCode = token ? fake.codes.get(token) : undefined;
    if (byCode) {
      fake.codes.delete(token as string);
      const issued = `issued-token-for-${byCode.split("@")[0]}-000000`;
      fake.sessions.set(issued, byCode);
      const who = seen(byCode);
      return Response.json(who ? { ...who, token: issued, next: back, set_cookie: `chancela_app_session=${issued}; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax; Secure` } : { valid: false, next: login, login_url: login });
    }
    const who = seen(token ? fake.sessions.get(token) : undefined);
    return Response.json(who ? { ...who, next: null } : { valid: false, next: login, login_url: login });
  }
  if (url.pathname === "/api/v1/tokens/resolve") return Response.json(seen(fake.apiTokens.get(body?.token)) ?? { valid: false });
  if (url.pathname === "/api/v1/users" && request.method === "GET") {
    if (!fake.canList) return Response.json({ error: { code: "not_allowed" } }, { status: 403 });
    const all = [...fake.users].sort(([a], [b]) => (a < b ? -1 : 1)).filter(([email]) => email > (url.searchParams.get("cursor") ?? ""));
    const page = all.slice(0, 2); // tiny pages, so paging is exercised
    return Response.json({
      users: page.map(([email, user]) => ({ email, active: user.active, admin: user.admin === true, root: user.root === true, props: user.active ? user.props : {} })),
      next_cursor: all.length > 2 ? page[1][0] : null,
    });
  }
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

const READS = { readAll: true };
const WRITES = { writeAll: true };
const EVERYTHING = { edit: true };
const WRITER = EVERYTHING; // writeAll does what an administrator does
const READER = { edit: false };

/**
 * Adds the person to the stand-in (an administrator of Chancela, its root, or with this app's props) and
 * returns the cookie of a browser where they are signed in. "root" is the root alone, with `admin` false,
 * so that the root is shown to count by itself.
 */
function signIn(fake: Fake, email: string, access: "admin" | "root" | Json = {}): string {
  fake.users.set(email, access === "admin" ? { active: true, admin: true, props: {} }
    : access === "root" ? { active: true, admin: false, root: true, props: {} }
    : { active: true, props: { ...access } });
  const token = `session-token-of-${email.split("@")[0]}-0000`;
  fake.sessions.set(token, email);
  return `chancela_app_session=${token}`;
}

export default function ({ test, assert }: Tests) {
  /** A test with the two secrets set and the stand-in answering as Chancela. */
  function chancela(name: string, run: (app: App, fake: Fake) => Promise<void>, withSecrets: Record<string, string> = secrets) {
    const fake: Fake = { users: new Map(), schemas: [], sessions: new Map(), codes: new Map(), apiTokens: new Map(), canList: true, origins: [], down: false, calls: [] };
    test(name, { secrets: withSecrets, http: async (request) => answer(fake, request, request.method === "GET" ? null : ((await request.json().catch(() => null)) as Json | null)) },
      (app) => run(app, fake));
  }
  const post = (app: App, path: string, body?: unknown, cookie = "", method = "POST") =>
    app.fetch(path, { method, headers: cookie ? { Cookie: cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async (app: App, path: string, cookie: string) => (await (await app.fetch(path, { headers: { Cookie: cookie } })).json()) as Json;
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);

  test("an administrator of Chancela may do everything, whatever the props; the others only what this app's props give", () => {
    for (const props of [{}, { ...READS, ...WRITES }, { readAll: false, writeAll: false }, null]) {
      assert.equal(canOf(true, props), EVERYTHING, JSON.stringify(props));
    }
    assert.equal(canOf(false, {}), null, "without a prop, no access");
    assert.equal(canOf(false, READS), READER, "readAll only sees");
    assert.equal(canOf(false, WRITES), WRITER, "writeAll does everything");
    assert.equal(canOf(false, { ...READS, ...WRITES }), WRITER);
    assert.equal(canOf(false, { ...READS, writeAll: false }), READER);
    // Only the boolean true grants, for the props and for `admin` alike.
    for (const props of [
      { readAll: false }, { readAll: "true" }, { writeAll: 1 }, { writeAll: "yes" }, { readAll: null },
      { tasks: { readAll: true } }, { ReadAll: true }, { "tasks.readAll": true }, { "tasks.editAll": true }, { "tasks.complete": true }, { role: "administrador" }, { admin: true },
    ]) assert.equal(canOf(false, props), null, JSON.stringify(props));
    for (const admin of ["true", 1, "admin", {}, null, undefined]) assert.equal(canOf(admin, WRITES), WRITER, `admin: ${JSON.stringify(admin)}`);
    for (const props of [null, "writeAll", ["writeAll"], 7]) assert.equal(canOf(false, props), null, JSON.stringify(props));
  });

  test("an administrator or the root of Chancela administers here; only the boolean true counts", () => {
    for (const data of [{ admin: true }, { root: true }, { admin: true, root: true }, { admin: false, root: true }, { admin: true, root: false }]) {
      assert.equal(administers(data), true, JSON.stringify(data));
    }
    for (const data of [{}, { admin: false, root: false }, { admin: "true" }, { root: 1 }, { props: { admin: true, root: true } }, null, undefined, "admin", [true]]) {
      assert.equal(administers(data), false, JSON.stringify(data));
    }
  });

  chancela("the app sends its schema to Chancela once, before the first question about a person", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 200);
    assert(fake.calls.filter((call) => call === "PUT /api/v1/schema").length <= 1, "at most once per instance");
    if (fake.schemas.length > 0) {
      const [schema] = fake.schemas;
      assert.equal(Object.keys(schema.properties).sort(), ["readAll", "writeAll"]);
      for (const key of ["readAll", "writeAll"]) assert.equal([schema.properties[key].type, schema.properties[key].default], ["boolean", false], key);
      assert(fake.calls.indexOf("PUT /api/v1/schema") < fake.calls.indexOf("POST /api/v1/sessions/resolve"), "the schema goes first");
    }
  });

  chancela("the front page sends a signed-out person to Chancela and takes them back in with the code", async (app, fake) => {
    fake.users.set(ANA, { active: true, admin: true, props: {} });

    const first = await app.fetch("/");
    assert.equal(first.status, 302);
    const login = new URL(first.headers.get("Location") ?? "");
    assert.equal([login.origin, login.pathname], [URL_, "/auth/app/start"]);
    const back = new URL(login.searchParams.get("return") ?? "");
    const state = back.searchParams.get("s") ?? "";
    assert.equal(back.pathname, "/");
    assert.equal(cookiesOf(first), [`mc_login=${state}`]);
    assert(state.length === 43, "a fresh random state");

    // Chancela sends the person back with a one-time code.
    fake.codes.set("one-time-code-0000000000", ANA);
    const returned = await app.fetch(`/?s=${state}&chancela_code=one-time-code-0000000000`, { headers: { Cookie: `mc_login=${state}` } });
    assert.equal([returned.status, returned.headers.get("Location")], [302, "/"]);
    const session = cookiesOf(returned).find((pair) => pair.startsWith("chancela_app_session="))!;
    assert(returned.headers.getSetCookie().some((line) => line.startsWith("mc_login=;")), "the state is used up");

    const board = await app.fetch("/", { headers: { Cookie: session } });
    assert.equal(board.status, 200);
    const html = await board.text();
    assert(html.includes("/assets/app.js"));
    // The brand is the label folder's, whatever it is: name, logo, tag, icon and theme.
    for (const part of [`<title>${LABEL.name}</title>`, `src="${LABEL.logo}"`, `src="${LABEL.logoDark}"`, `<span class="prod">${LABEL.product}</span>`, `href="${LABEL.favicon}"`, 'href="/label/theme.css"']) {
      assert(html.includes(part), part);
    }
    for (const path of [LABEL.logo, LABEL.logoDark, LABEL.favicon, "/label/theme.css"]) assert.equal((await app.fetch(path)).status, 200, path);
    assert((board.headers.get("Content-Security-Policy") ?? "").includes("frame-ancestors 'none'"));
    assert.equal((await get(app, "/api/board", session)).me, { id: ANA, admin: true, username: "ana", email: ANA, can: EVERYTHING });

    // A code that reaches another browser (no matching state) is not traded: that person signs in as themselves.
    fake.codes.set("one-time-code-1111111111", ANA);
    for (const headers of [{}, { Cookie: "mc_login=someone-elses-state-00000" }, { Cookie: "mc_login=" }] as Record<string, string>[]) {
      const planted = await app.fetch(`/?s=${state}&chancela_code=one-time-code-1111111111`, { headers });
      assert.equal([planted.status, new URL(planted.headers.get("Location") ?? "").origin], [302, URL_]);
      assert(!cookiesOf(planted).some((pair) => pair.startsWith("chancela_app_session=")));
    }
    assert(fake.codes.has("one-time-code-1111111111"), "the planted code was never sent to Chancela");

    // Signing out of this app drops its cookie; the page after it does not sign in again by itself.
    const out = await post(app, "/api/logout", undefined, session);
    assert.equal(out.status, 204);
    assert(out.headers.getSetCookie()[0].startsWith("chancela_app_session=; "));
    const bye = await app.fetch("/saiu");
    assert.equal(bye.status, 200);
    assert((await bye.text()).includes(`${URL_}/me`));
    for (const gone of ["/login", "/setup", "/convite", "/admin-invite"]) assert.equal((await app.fetch(gone)).status, 404, gone);
  });

  chancela("access follows Chancela at once: signed out, deactivated or without a prop", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await app.fetch("/api/board")).status, 401);
    assert.equal((await post(app, "/api/cards", { title: "x" })).status, 401);
    const foreign = await app.fetch("/api/cards", { method: "POST", headers: { Cookie: ana, Origin: "https://evil.example" }, body: JSON.stringify({ title: "x" }) });
    assert.equal(foreign.status, 403);

    // Demoted in Chancela: the very next request is a common user.
    fake.users.get(ANA)!.admin = false;
    fake.users.get(ANA)!.props = { ...WRITES };
    assert.equal((await get(app, "/api/board", ana)).me.admin, false);
    assert.equal((await post(app, "/api/columns", { name: "X" }, ana)).status, 201, "writeAll still changes everything");
    fake.users.get(ANA)!.props = { ...READS };
    assert.equal((await post(app, "/api/columns", { name: "Y" }, ana)).status, 403);

    // No prop of this app: no access, and the front page names the props instead of looping.
    for (const props of [{}, { role: "administrador", "tasks.editAll": true, "plataform.readAll": true }, { readAll: "true", writeAll: 1 }, { readAll: false }]) {
      fake.users.get(ANA)!.props = props;
      const refused = await app.fetch("/api/board", { headers: { Cookie: ana } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ACCESS"], JSON.stringify(props));
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403);
      const html = await page.text();
      assert(html.includes(ANA) && html.includes("<code>readAll</code>") && html.includes("<code>writeAll</code>") && !html.includes("app.js"));
    }

    fake.users.get(ANA)!.props = { ...WRITES };
    fake.users.get(ANA)!.active = false;
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 401);
    const again = await app.fetch("/", { headers: { Cookie: ana } });
    assert.equal([again.status, new URL(again.headers.get("Location") ?? "").origin], [302, URL_], "back to Chancela's sign-in");
  });

  chancela("without the secrets, the front page explains how to set Chancela up", async (app, fake) => {
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    const html = await page.text();
    for (const expected of ["CHANCELA_URL", "CHANCELA_API_KEY", "<code>readAll</code>", "<code>writeAll</code>", "Listar usuários", "Variables and Secrets"]) {
      assert(html.includes(expected), expected);
    }
    assert(/Sites deste app, escreva <code>https?:\/\/[^<]+<\/code>/.test(html), "it shows this app's own address to register");
    const refused = await app.fetch("/api/board");
    assert.equal([refused.status, ((await refused.json()) as Json).error.code], [503, "CHANCELA_NOT_CONFIGURED"]);
    assert.equal(fake.calls, [], "nothing is sent anywhere");
  }, {});

  chancela("a secret in the wrong form counts as missing, by name", async (app, fake) => {
    const html = await (await app.fetch("/")).text();
    assert(html.includes("Falta configurar: <code>CHANCELA_URL</code> e <code>CHANCELA_API_KEY</code>"));
    assert(!html.includes("not-a-credential") && !html.includes("plain.example"), "never a value");
    assert.equal(fake.calls, []);
  }, { CHANCELA_URL: "http://plain.example", CHANCELA_API_KEY: "not-a-credential" });

  chancela("a credential Chancela refuses, or a site it does not know, shows the guide; Chancela down says so", async (app, fake) => {
    const refused = await app.fetch("/");
    assert.equal(refused.status, 503);
    const html = await refused.text();
    assert(html.includes("<b>Motivo:</b> O Chancela recusou a credencial deste sistema"), "it names the credential as the reason");
    assert(!html.includes("recusou o endereço"), "and not the site");
    const api = await app.fetch("/api/board", { headers: { Cookie: signIn(fake, ANA, WRITES) } });
    const error = ((await api.json()) as Json).error;
    assert.equal([api.status, error.code], [503, "CHANCELA_REFUSED"]);
    assert(error.message.includes("recusou a credencial"));
  }, { ...secrets, CHANCELA_API_KEY: "chk_anotheranotheranotheranotheranotheranoth" });

  chancela("a site not registered in Chancela shows the guide, and Chancela down says so", async (app, fake) => {
    fake.origins = ["https://somewhere-else.example"];
    const unknown = await app.fetch("/");
    assert.equal(unknown.status, 503);
    const html = await unknown.text();
    assert(html.includes("<b>Motivo:</b> O Chancela aceitou a credencial, mas recusou o endereço deste sistema"), "it names the site as the reason");
    assert(/O endereço recusado foi <code>https?:\/\/[^<]+<\/code>/.test(html), "and shows the address that was refused");
    assert(!html.includes("recusou a credencial"), "and not the credential");

    fake.origins = [];
    fake.down = true;
    const down = await app.fetch("/");
    assert.equal(down.status, 503);
    assert((await down.text()).includes("Chancela fora do ar"));
    const api = await app.fetch("/api/board", { headers: { Cookie: signIn(fake, ANA, WRITES) } });
    assert.equal([api.status, ((await api.json()) as Json).error.code], [503, "CHANCELA_UNAVAILABLE"]);
  });

  chancela("behind a domain that only forwards, PUBLIC_ORIGIN is the address this app tells Chancela and expects from browsers", async (app, fake) => {
    fake.origins = ["https://tasks.exemplo.com"];
    const first = await app.fetch("/");
    assert.equal(first.status, 302);
    const back = new URL(new URL(first.headers.get("Location") ?? "").searchParams.get("return") ?? "");
    assert.equal(back.origin, "https://tasks.exemplo.com");
    assert(first.headers.getSetCookie()[0].endsWith("; Secure"), "the public address is https");

    // The browser sends the public address as Origin; the address the server sees is no longer accepted.
    const ana = signIn(fake, ANA, "admin");
    const send = (origin: string) => app.fetch("/api/cards", { method: "POST", headers: { Cookie: ana, Origin: origin }, body: JSON.stringify({ title: "x" }) });
    assert.equal((await send("https://tasks.exemplo.com")).status, 201);
    assert.equal((await send("https://evil.example")).status, 403);

    // When Chancela does not know that address, the page names it as the one refused.
    fake.origins = ["https://somewhere-else.example"];
    assert((await (await app.fetch("/")).text()).includes("O endereço recusado foi <code>https://tasks.exemplo.com</code>"));
  }, { ...secrets, PUBLIC_ORIGIN: "https://tasks.exemplo.com/" });

  chancela("a PUBLIC_ORIGIN that is not just a site is reported by name, and nothing is sent", async (app, fake) => {
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    const html = await page.text();
    assert(html.includes("Falta configurar: <code>PUBLIC_ORIGIN</code>") && !html.includes("tasks.exemplo.com/quadro"), "by name, never the value");
    assert.equal(fake.calls, []);
  }, { ...secrets, PUBLIC_ORIGIN: "https://tasks.exemplo.com/quadro" });

  chancela("API mode: a personal token made in Chancela acts as its owner", async (app, fake) => {
    const cookie = signIn(fake, ANA, "admin");
    signIn(fake, BIA, WRITES);
    const admin = `cht_${"a".repeat(43)}`, basic = `cht_${"b".repeat(43)}`;
    fake.apiTokens.set(admin, ANA).set(basic, BIA);
    const call = (token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      app.fetch(path, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

    assert.equal(((await (await call(basic, "GET", "/api/board")).json()) as Json).me, { id: BIA, admin: false, username: "bia", email: BIA, can: WRITER });
    const vera = `cht_${"c".repeat(43)}`;
    signIn(fake, "vera@exemplo.com", READS);
    fake.apiTokens.set(vera, "vera@exemplo.com");
    assert.equal((await call(vera, "POST", "/api/columns", { name: "Pela API" })).status, 403, "the token has its owner's permissions");
    assert.equal((await call(vera, "GET", "/api/board")).status, 200);
    const made = await call(admin, "POST", "/api/cards", { title: "Pela API", ownerId: BIA });
    assert.equal(made.status, 201);
    const { card } = (await made.json()) as Json;
    assert.equal((await call(basic, "PATCH", `/api/cards/${card.id}`, { col: "done" })).status, 200, "and may complete a task, like its owner");
    assert.equal((await call(vera, "DELETE", `/api/cards/${card.id}`)).status, 403);
    assert.equal((await call(basic, "DELETE", `/api/cards/${card.id}`)).status, 200);

    // A bad token never falls back to the cookie, and other kinds of token are not accepted.
    for (const bad of [`cht_${"z".repeat(43)}`, "cht_short", "mjc_" + "a".repeat(43), KEY, "session-token-of-ana-0000"]) {
      const refused = await call(bad, "GET", "/api/board", undefined, { Cookie: cookie });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [401, "INVALID_TOKEN"], bad);
    }
    const other = await app.fetch("/api/board", { headers: { Cookie: cookie, Authorization: "Basic YTpi" } });
    assert.equal(other.status, 401, "nor does an Authorization that is not a Bearer");
    assert(!fake.calls.some((line) => line.includes("sessions/resolve")), "an API token is never sent as a session");

    fake.apiTokens.delete(basic); // revoked in Chancela
    assert.equal((await call(basic, "GET", "/api/board")).status, 401);
    fake.users.get(ANA)!.active = false;
    assert.equal((await call(admin, "GET", "/api/board")).status, 401);
  });

  chancela("the people who can be put in charge are the administrators of Chancela and who has writeAll", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    signIn(fake, BIA, WRITES);
    fake.users.set("caio@exemplo.com", { active: true, props: {} }); // no prop: not a person here
    fake.users.set("dani@exemplo.com", { active: false, props: { ...WRITES } });
    fake.users.set("edu@exemplo.com", { active: true, props: { ...WRITES } });
    fake.users.set("fabi@exemplo.com", { active: true, props: { ...READS } }); // only sees the board: cannot be in charge
    fake.users.set("gil@exemplo.com", { active: true, props: { role: "administrador", "tasks.complete": true } }); // the old props mean nothing
    fake.users.set("hugo@exemplo.com", { active: false, admin: true, props: {} }); // a deactivated administrator
    fake.users.set("ivo@exemplo.com", { active: true, props: { readAll: false, writeAll: false } });
    fake.users.set("joana@exemplo.com", { active: true, props: { writeAll: "true" } }); // not a boolean
    fake.users.set("rosa@exemplo.com", { active: true, admin: false, root: true, props: {} }); // the root
    fake.users.set("tito@exemplo.com", { active: true, root: "true" as unknown as boolean, props: {} }); // not a boolean

    const board = await get(app, "/api/board", ana);
    assert.equal(board.chancela, { url: URL_, listed: true });
    assert.equal(board.people.map((p: Json) => [p.id, p.username, p.role, p.status]), [
      [ANA, "ana", "admin", "active"], [BIA, "bia", "basic", "active"], ["edu@exemplo.com", "edu", "basic", "active"],
      ["rosa@exemplo.com", "rosa", "admin", "active"],
    ]);
    // Someone who never opened the board can be put in charge; someone without access cannot.
    const { card } = (await (await post(app, "/api/cards", { title: "Tarefa", ownerIds: ["edu@exemplo.com", BIA] }, ana)).json()) as Json;
    assert.equal(card.ownerIds, ["edu@exemplo.com", BIA]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "dani@exemplo.com" }, ana)).status, 422);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "caio@exemplo.com" }, ana)).status, 422);
    for (const email of ["fabi@exemplo.com", "gil@exemplo.com", "hugo@exemplo.com", "ivo@exemplo.com", "joana@exemplo.com", "tito@exemplo.com"]) {
      assert.equal((await post(app, "/api/cards", { title: "x", ownerId: email }, ana)).status, 422, email);
    }

    // The copy is refreshed at most once a minute: polling the board does not list again.
    const lists = () => fake.calls.filter((line) => line === "GET /api/v1/users").length;
    const before = lists();
    await get(app, "/api/board", ana);
    assert.equal(lists(), before);

    // Someone who loses access stays on their tasks, shown as without access, and cannot be added to new ones.
    // (An unknown e-mail makes the app take a fresh look at Chancela before refusing.)
    fake.users.get("edu@exemplo.com")!.active = false;
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "nobody@exemplo.com" }, ana)).status, 422);
    assert(lists() > before);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "edu@exemplo.com" }, ana)).status, 422);
    const after = await get(app, "/api/board", ana);
    assert.equal(after.people.find((p: Json) => p.id === "edu@exemplo.com").status, "disabled");
    assert.equal(after.cards[0].ownerIds, ["edu@exemplo.com", BIA]);
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["edu@exemplo.com"] }, ana, "PATCH")).status, 200, "already in charge: may stay");
  });

  chancela("without the power to list users, the board knows only who has opened it", async (app, fake) => {
    fake.canList = false;
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    let board = await get(app, "/api/board", ana);
    assert.equal([board.chancela.listed, board.people.map((p: Json) => p.id)], [false, [ANA]]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: BIA }, ana)).status, 422);
    await get(app, "/api/board", bia);
    board = await get(app, "/api/board", ana);
    assert.equal(board.people.map((p: Json) => p.id), [ANA, BIA]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: BIA }, ana)).status, 201);
  });

  chancela("administrators do everything on tasks and columns", async (app, fake) => {
    const admin = signIn(fake, ANA, "admin");
    signIn(fake, BIA, WRITES);
    const user = { id: BIA }, ana = { id: ANA };

    const created = await post(app, "/api/cards", { title: "Revisar contrato", prio: "alta", ownerId: user.id }, admin);
    assert.equal(created.status, 201);
    const { card } = (await created.json()) as Json;
    assert.equal([card.col, card.prio, card.ownerId, card.version, card.doneAt], ["todo", "alta", user.id, 1, 0]);
    assert.equal((await post(app, "/api/cards", { title: "" }, admin)).status, 422);

    assert.equal((await post(app, `/api/cards/${card.id}`, { version: 1, due: "2030-01-31", tema: "Jurídico" }, admin, "PATCH")).status, 200);
    assert.equal((await post(app, `/api/cards/${card.id}/comments`, { text: "Olhei hoje." }, admin)).status, 201);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: true }, admin)).status, 200);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: false }, admin)).status, 200);
    const copy = ((await (await post(app, `/api/cards/${card.id}/duplicate`, undefined, admin)).json()) as Json).card;
    assert.equal([copy.title, copy.due, copy.ownerId], ["Revisar contrato (cópia)", "2030-01-31", user.id]);

    // Several people in charge: ownerIds holds them all, ownerId the first one.
    const many = (await (await post(app, `/api/cards/${card.id}`, { ownerIds: [user.id, ana.id] }, admin, "PATCH")).json()) as Json;
    assert.equal([many.card.ownerIds, many.card.ownerId], [[user.id, ana.id], user.id]);
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["nobody@exemplo.com"] }, admin, "PATCH")).status, 422);
    fake.users.set("caio@exemplo.com", { active: true, props: { ...WRITES } });
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["Caio@Exemplo.com"] }, admin, "PATCH")).status, 200, "someone new in Chancela can be put in charge at once");
    await post(app, `/api/cards/${card.id}`, { ownerIds: [user.id, ana.id] }, admin, "PATCH");
    const none = (await (await post(app, `/api/cards/${card.id}`, { ownerIds: [] }, admin, "PATCH")).json()) as Json;
    assert.equal([none.card.ownerIds, none.card.ownerId], [[], null]);

    const log = (await get(app, `/api/cards/${card.id}/log`, admin)).log as Json[];
    assert.equal(log.map((l) => [l.k, l.m, l.by]).reverse(), [
      ["a", "criou a tarefa", "ana"],
      ["a", "definiu o prazo para 31/01/2030; definiu o tema Jurídico", "ana"],
      ["c", "Olhei hoje.", "ana"],
      ["a", "arquivou", "ana"],
      ["a", "desarquivou", "ana"],
      ["a", "definiu os responsáveis: bia, ana", "ana"],
      ["a", "definiu o responsável: caio", "ana"],
      ["a", "definiu os responsáveis: bia, ana", "ana"],
      ["a", "removeu os responsáveis", "ana"],
    ]);

    assert.equal((await post(app, `/api/cards/${copy.id}`, undefined, admin, "DELETE")).status, 200);
    assert.equal((await post(app, `/api/cards/${copy.id}`, undefined, admin, "DELETE")).status, 404);
    assert.equal((await get(app, "/api/board", admin)).cards.length, 1);
  });

  chancela("readAll only sees, writeAll and the administrators of Chancela change everything; without one of them nobody gets in", async (app, fake) => {
    const admin = signIn(fake, ANA, "admin");
    const { card } = (await (await post(app, "/api/cards", { title: "Revisar contrato" }, admin)).json()) as Json;
    const forbidden = async (response: Response, why: string) => assert.equal([response.status, ((await response.json()) as Json).error.code], [403, "FORBIDDEN"], why);
    const patch = (cookie: string, body: unknown) => post(app, `/api/cards/${card.id}`, body, cookie, "PATCH");
    // What writeAll (and an administrator) may do.
    const edits = (cookie: string): [string, () => Promise<Response>][] => [
      ["create", () => post(app, "/api/cards", { title: "x" }, cookie)],
      ["edit", () => patch(cookie, { title: "Outro título" })],
      ["move elsewhere", () => patch(cookie, { col: "doing" })],
      ["complete and edit at once", () => patch(cookie, { col: "done", title: "Outro título" })],
      ["comment", () => post(app, `/api/cards/${card.id}/comments`, { text: "Oi" }, cookie)],
      ["archive", () => post(app, `/api/cards/${card.id}/archive`, { archived: true }, cookie)],
      ["duplicate", () => post(app, `/api/cards/${card.id}/duplicate`, undefined, cookie)],
      ["archive done", () => post(app, "/api/archive-done", undefined, cookie)],
    ];
    // The board itself, and what cannot be undone: writeAll too.
    const manages = (cookie: string): [string, () => Promise<Response>][] => [
      ["delete", () => post(app, `/api/cards/${card.id}`, undefined, cookie, "DELETE")],
      ["new column", () => post(app, "/api/columns", { name: "Bloqueado" }, cookie)],
      ["edit column", () => post(app, "/api/columns/todo", { name: "X" }, cookie, "PATCH")],
      ["move column", () => post(app, "/api/columns/todo/move", { direction: 1 }, cookie)],
      ["delete column", () => post(app, "/api/columns/review", undefined, cookie, "DELETE")],
      ["import", () => post(app, "/api/import", { cards: [{ title: "x" }] }, cookie)],
    ];
    const reads = async (cookie: string, why: string) => {
      assert.equal((await get(app, "/api/board", cookie)).cards.length, 1, why);
      assert((await get(app, `/api/cards/${card.id}/log`, cookie)).log.length >= 1, why);
      assert.equal((await app.fetch("/api/export", { headers: { Cookie: cookie } })).status, 200, why);
    };

    // readAll: sees the board, changes nothing, and is not someone to put in charge.
    const reader = signIn(fake, "vera@exemplo.com", READS);
    await reads(reader, "readAll");
    assert.equal((await get(app, "/api/board", reader)).me.can, READER);
    for (const [why, run] of [...edits(reader), ...manages(reader)]) await forbidden(await run(), `readAll: ${why}`);
    await forbidden(await patch(reader, { col: "done" }), "readAll: complete");
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["vera@exemplo.com"] }, admin, "PATCH")).status, 422, "readAll: not in charge");

    // writeAll: reads, may be in charge, and changes everything.
    const writer = signIn(fake, "edu@exemplo.com", WRITES);
    await reads(writer, "writeAll");
    assert.equal((await get(app, "/api/board", writer)).me.can, WRITER);
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["edu@exemplo.com"] }, admin, "PATCH")).status, 200, "writeAll: may be in charge");
    const done = await patch(writer, { col: "done" });
    assert.equal(done.status, 200);
    assert(((await done.json()) as Json).card.doneAt > 0);
    const log = (await get(app, `/api/cards/${card.id}/log`, writer)).log as Json[];
    assert.equal([log[0].m, log[0].by], ['moveu para "Concluído"', "edu"]);
    const made = (await (await post(app, "/api/cards", { title: "Nova", ownerIds: ["edu@exemplo.com"] }, writer)).json()) as Json;
    assert.equal([made.card.title, made.card.ownerIds], ["Nova", ["edu@exemplo.com"]]);
    for (const body of [{ title: "Outro título" }, { col: "doing" }, { col: "done" }, { col: "todo", title: "Revisar contrato" }]) {
      assert.equal((await patch(writer, body)).status, 200, `writeAll: ${JSON.stringify(body)}`);
    }
    assert.equal((await post(app, `/api/cards/${card.id}/comments`, { text: "Oi" }, writer)).status, 201);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: true }, writer)).status, 200);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: false }, writer)).status, 200);
    const copy = (await (await post(app, `/api/cards/${made.card.id}/duplicate`, undefined, writer)).json()) as Json;
    assert.equal(copy.card.title, "Nova (cópia)");
    assert.equal((await post(app, "/api/archive-done", undefined, writer)).status, 200);
    for (const id of [made.card.id, copy.card.id]) assert.equal((await post(app, `/api/cards/${id}`, undefined, writer, "DELETE")).status, 200, "writeAll: deletes");
    const { column } = (await (await post(app, "/api/columns", { name: "Bloqueado" }, writer)).json()) as Json;
    assert.equal((await post(app, `/api/columns/${column?.id ?? "todo"}`, { name: "Parado" }, writer, "PATCH")).status, 200, "writeAll: edits a column");
    assert.equal((await post(app, "/api/columns/todo/move", { direction: 1 }, writer)).status, 200, "writeAll: moves a column");
    assert.equal((await post(app, "/api/columns/todo/move", { direction: -1 }, writer)).status, 200);
    assert.equal((await post(app, "/api/columns/review", undefined, writer, "DELETE")).status, 200, "writeAll: deletes a column");
    const imported = (await (await post(app, "/api/import", { cards: [{ title: "x" }] }, writer)).json()) as Json;
    assert.equal(imported.imported, 1, "writeAll: imports");

    // No prop of this app, the old props, or a prop that is not the boolean true: no access at all.
    for (const props of [{}, { "tasks.readAll": true, "tasks.editAll": true, "tasks.complete": true, role: "administrador" }, { readAll: false }, { readAll: "true" }, { writeAll: 1 }]) {
      const nobody = signIn(fake, "zeca@exemplo.com", props);
      for (const [why, run] of [["board", () => app.fetch("/api/board", { headers: { Cookie: nobody } })], ["export", () => app.fetch("/api/export", { headers: { Cookie: nobody } })], ...edits(nobody), ...manages(nobody)] as [string, () => Promise<Response>][]) {
        const refused = await run();
        assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ACCESS"], `${JSON.stringify(props)}: ${why}`);
      }
    }

    // An administrator of Chancela with both props off still does everything.
    const boss = signIn(fake, "rui@exemplo.com", "admin");
    fake.users.get("rui@exemplo.com")!.props = { readAll: false, writeAll: false };
    assert.equal((await get(app, "/api/board", boss)).me.can, EVERYTHING);
    assert.equal((await post(app, "/api/columns", { name: "Bloqueado" }, boss)).status, 201);
    assert.equal((await post(app, `/api/cards/${card.id}`, undefined, boss, "DELETE")).status, 200);

    // The root of Chancela does everything too, even with admin false in the answer.
    const root = signIn(fake, "rosa@exemplo.com", "root");
    const seen = (await get(app, "/api/board", root)).me;
    assert.equal([seen.admin, seen.can], [true, EVERYTHING]);
    assert.equal((await post(app, "/api/columns", { name: "Revisão" }, root)).status, 201);
  });

  chancela("the last column is done, and edits by two people do not overwrite each other", async (app, fake) => {
    const cookie = signIn(fake, ANA, "admin");
    const patch = (id: string, body: unknown) => post(app, `/api/cards/${id}`, body, cookie, "PATCH");
    const { card } = (await (await post(app, "/api/cards", { title: "Tarefa", checklist: [{ text: "a", done: true }, { text: "b" }] }, cookie)).json()) as Json;

    // Same number of items and of done items, different content: it must still be saved.
    const swapped = ((await (await patch(card.id, { version: 1, checklist: [{ text: "a" }, { text: "c", done: true }] })).json()) as Json).card;
    assert.equal(swapped.checklist.map((i: Json) => [i.text, i.done]), [["a", false], ["c", true]]);

    const stale = await patch(card.id, { version: 1, title: "Título antigo" });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as Json).card.title, "Tarefa");

    const moved = ((await (await patch(card.id, { col: "done" })).json()) as Json).card;
    assert(moved.doneAt > 0, "entering the last column marks it done");
    assert.equal(((await (await patch(card.id, { col: "doing" })).json()) as Json).card.doneAt, 0);
    assert.equal((await patch(card.id, { col: "nope" })).status, 422);

    // A new column goes before the last one, so "done" stays where it was.
    assert.equal((await post(app, "/api/columns", { name: "Bloqueado", wip: 200 }, cookie)).status, 201);
    let board = await get(app, "/api/board", cookie);
    assert.equal(board.columns.map((c: Json) => c.name), ["A fazer", "Em andamento", "Em revisão", "Bloqueado", "Concluído"]);
    assert.equal(board.columns[3].wip, 99);

    // Reordering changes which column is last, and the done marks follow.
    await patch(card.id, { col: "review" });
    await post(app, "/api/columns/done/move", { direction: -1 }, cookie);
    await post(app, "/api/columns/done/move", { direction: -1 }, cookie);
    await post(app, `/api/columns/${board.columns[3].id}/move`, { direction: -1 }, cookie);
    board = await get(app, "/api/board", cookie);
    assert.equal(board.columns.map((c: Json) => c.name), ["A fazer", "Em andamento", "Concluído", "Bloqueado", "Em revisão"]);
    assert(board.cards[0].doneAt > 0, "the task is now in the last column");

    assert.equal(((await (await post(app, "/api/columns/review", undefined, cookie, "DELETE")).json()) as Json).error.code, "COLUMN_NOT_EMPTY");
    assert.equal((await post(app, "/api/archive-done", undefined, cookie)).status, 200);
    assert.equal((await get(app, "/api/board", cookie)).cards[0].archived, true);
    assert.equal((await post(app, "/api/columns/todo", undefined, cookie, "DELETE")).status, 200);
  });

  // The move from accounts kept here to people from Chancela, on a database that already has data.
  chancela("the board is exported as JSON and imported back as new tasks", async (app, fake) => {
    const ana = signIn(fake, ANA, "admin");
    const bia = signIn(fake, BIA, WRITES);
    await get(app, "/api/board", bia);
    const made = (await (await post(app, "/api/cards", { title: "Contrato", desc: "Revisar", col: "review", prio: "alta", due: "2030-01-31", tema: "Jurídico", ownerIds: [BIA], checklist: [{ text: "Ler", done: true }] }, ana)).json()) as Json;
    await post(app, `/api/cards/${made.card.id}/comments`, { text: "Urgente" }, ana);
    await post(app, "/api/cards", { title: "Antiga", col: "done" }, ana);
    await post(app, "/api/archive-done", undefined, ana);

    // Anyone who sees the board can export it; the file is a download.
    const exported = await app.fetch("/api/export", { headers: { Cookie: bia } });
    assert.equal(exported.status, 200);
    assert((exported.headers.get("Content-Disposition") ?? "").startsWith('attachment; filename="tarefas-'));
    const file = (await exported.json()) as Json;
    assert.equal([file.app, file.version, file.columns.length, file.cards.length], ["moljud-control", 1, 4, 2]);
    const contrato = file.cards.find((c: Json) => c.title === "Contrato");
    assert.equal([contrato.colName, contrato.prio, contrato.due, contrato.ownerIds, contrato.comments.map((c: Json) => [c.by, c.text])], ["Em revisão", "alta", "2030-01-31", [BIA], [[ANA, "Urgente"]]]);

    // Whoever only reads does not import, and a file that is not an export changes nothing.
    assert.equal((await post(app, "/api/import", file, signIn(fake, "vera@exemplo.com", READS))).status, 403);
    assert.equal((await post(app, "/api/import", { tasks: [] }, ana)).status, 422);
    const bad = await post(app, "/api/import", { cards: [{ title: "Boa" }, { title: "Ruim", prio: "urgente" }] }, ana);
    assert.equal(bad.status, 422);
    assert((((await bad.json()) as Json).error.fields.cards as string).startsWith("Tarefa 2 do arquivo"));
    assert.equal((await get(app, "/api/board", ana)).cards.length, 2);

    // The column is found by name when its id is unknown; someone without access is left out.
    contrato.col = "another-board-id";
    contrato.ownerIds = [BIA, "gone@moljud.example"];
    const imported = await post(app, "/api/import", file, ana);
    assert.equal([imported.status, (await imported.json()) as Json], [201, { imported: 2, ownersDropped: 1 }]);
    const board = await get(app, "/api/board", ana);
    assert.equal(board.cards.length, 4);
    const copy = board.cards.find((c: Json) => c.title === "Contrato" && c.id !== made.card.id);
    assert.equal([copy.col, copy.prio, copy.due, copy.tema, copy.ownerIds, copy.checklist.map((i: Json) => [i.text, i.done]), copy.comments, copy.archived], ["review", "alta", "2030-01-31", "Jurídico", [BIA], [["Ler", true]], 1, false]);
    const old = board.cards.find((c: Json) => c.title === "Antiga" && c.archived && c.id !== made.card.id && c.createdAt === copy.createdAt);
    assert(old && old.col === "done" && old.doneAt > 0, "archived and done come back as such");
    const history = (await get(app, `/api/cards/${copy.id}/log`, ana)).log;
    assert.equal(history.map((e: Json) => [e.k, e.by, e.m]), [["c", "ana (importado)", "Urgente"], ["a", "ana", "importou a tarefa de um arquivo"]]);
  });

  test("existing tasks keep their people: old ids become e-mails, and the accounts are dropped", async () => {
    // Node's own SQLite, named this way because the sandbox has no types for Node's modules.
    const { DatabaseSync } = (await import(["node", "sqlite"].join(":"))) as { DatabaseSync: new (path: string) => Sqlite };
    const sqlite = new DatabaseSync(":memory:");
    const run = (sql: string, params: SqlParam[]) =>
      sqlite.prepare(sql).all(...params.map((value) => (typeof value === "boolean" ? Number(value) : value))).map((row) => ({ ...(row as object) })) as Record<string, never>[];
    const db: Database = {
      query: async (sql: string, ...params: SqlParam[]) => run(sql, params) as never,
      batch: async (statements) => statements.map(([sql, ...params]) => run(sql, params)),
      destroy: async () => {},
    };
    const databases: Databases = {
      open: (_id, migrations) => {
        const moved = migrations.findIndex((sql) => sql.includes("CREATE TABLE people"));
        for (const sql of migrations.slice(0, moved)) sqlite.exec(sql);
        sqlite.exec(`
          INSERT INTO users (id, role, username, email, status, created_at, updated_at) VALUES
            ('adm_1', 'admin', 'ana', 'Ana@Exemplo.com', 'active', 1, 1), ('usr_2', 'basic', 'bia', 'bia@exemplo.com', 'disabled', 1, 1);
          INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('h', 'adm_1', 1, 2);
          INSERT INTO cards (id, title, col, pos, owner_id, owners, created_by, created_at, updated_at) VALUES
            ('c1', 'Duas pessoas', 'todo', 1000, 'usr_2', '["usr_2","adm_1"]', 'adm_1', 1, 1),
            ('c2', 'Ninguém', 'todo', 2000, NULL, '[]', 'usr_gone', 1, 1);
          INSERT INTO card_log (card_id, at, by, kind, msg) VALUES ('c1', 1, 'adm_1', 'a', 'criou a tarefa');
          INSERT INTO card_log (card_id, at, by, kind, msg, by_name) VALUES ('c2', 1, 'usr_gone', 'a', 'criou a tarefa', 'caio');
        `);
        for (const sql of migrations.slice(moved)) sqlite.exec(sql);
        return db;
      },
    };
    openDb(databases);

    assert.equal(await db.query("SELECT id, owner_id, owners, created_by FROM cards ORDER BY id"), [
      { id: "c1", owner_id: BIA, owners: `["${BIA}","${ANA}"]`, created_by: ANA },
      { id: "c2", owner_id: null, owners: "[]", created_by: "usr_gone" },
    ]);
    assert.equal(await db.query("SELECT card_id, by, by_name FROM card_log ORDER BY seq"), [
      { card_id: "c1", by: ANA, by_name: null }, { card_id: "c2", by: "usr_gone", by_name: "caio" },
    ]);
    assert.equal(await db.query("SELECT * FROM people ORDER BY email"), [
      { email: ANA, role: "admin", active: 0 }, { email: BIA, role: "basic", active: 0 },
    ], "inactive until Chancela confirms them");
    const tables = (await db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).map((row) => row.name);
    assert.equal(tables, ["audit_log", "card_log", "cards", "columns", "meta", "people"]);
  });
}
