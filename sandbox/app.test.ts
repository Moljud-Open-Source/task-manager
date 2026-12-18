import type { Database, Databases, SqlParam } from "../deps/databases.ts";
import type { App, Tests } from "../deps/testing.ts";
import { canOf, roleOf } from "./chancela.ts";
import { openDb } from "./db.ts";

// The users come from Chancela, so every test answers this app's calls to it with a
// small stand-in: who exists, which tokens open what, and whether listing is allowed.

const URL_ = "https://chancela.example.com";
const KEY = "chk_madeupmadeupmadeupmadeupmadeupmadeupmade"; // made up for tests
const secrets = { CHANCELA_URL: `${URL_}/`, CHANCELA_API_KEY: KEY };
const ANA = "ana@example.com";
const BIA = "bia@example.com";

type Json = Record<string, any>;
type Sqlite = { exec(sql: string): void; prepare(sql: string): { all(...params: unknown[]): unknown[] } };
type Fake = {
  users: Map<string, { active: boolean; props: Json }>;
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
    return user?.active ? { valid: true, email, expires_at: Date.now() + 3_600_000, props: user.props } : null;
  };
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
      users: page.map(([email, user]) => ({ email, active: user.active, props: user.active ? user.props : {} })),
      next_cursor: all.length > 2 ? page[1][0] : null,
    });
  }
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

const COMPLETE = { "tasks.complete": true };
const EVERYTHING = { edit: true, complete: true, assignable: true, admin: true };

/** Adds the person to the stand-in and returns the cookie of a browser where they are signed in. */
function signIn(fake: Fake, email: string, role?: string, flags: Json = {}): string {
  fake.users.set(email, { active: true, props: role === undefined ? { ...flags } : { role, ...flags } });
  const token = `session-token-of-${email.split("@")[0]}-0000`;
  fake.sessions.set(token, email);
  return `chancela_app_session=${token}`;
}

export default function ({ test, assert }: Tests) {
  /** A test with the two secrets set and the stand-in answering as Chancela. */
  function chancela(name: string, run: (app: App, fake: Fake) => Promise<void>, withSecrets: Record<string, string> = secrets) {
    const fake: Fake = { users: new Map(), sessions: new Map(), codes: new Map(), apiTokens: new Map(), canList: true, origins: [], down: false, calls: [] };
    test(name, { secrets: withSecrets, http: async (request) => answer(fake, request, request.method === "GET" ? null : ((await request.json().catch(() => null)) as Json | null)) },
      (app) => run(app, fake));
  }
  const post = (app: App, path: string, body?: unknown, cookie = "", method = "POST") =>
    app.fetch(path, { method, headers: cookie ? { Cookie: cookie } : {}, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async (app: App, path: string, cookie: string) => (await (await app.fetch(path, { headers: { Cookie: cookie } })).json()) as Json;
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]);

  test("only the prop role, with one of the accepted values, is a role", () => {
    assert.equal(["administrator", "employee", "visitor"].map((role) => roleOf({ role })), ["administrator", "employee", "visitor"]);
    // The Portuguese values of the first installations still work, as the same roles.
    assert.equal(["administrator", "employee", "visitor"].map((role) => roleOf({ role })), ["administrator", "employee", "visitor"]);
    for (const props of [{}, { role: "aprovador" }, { role: "admin" }, { role: "user" }, { role: "Administrator" }, { role: ["employee"] }, { role: "constructor" }, { role: "toString" }, { role: "hasOwnProperty" }, null, "employee", { other: "employee" }]) {
      assert.equal(roleOf(props), null, JSON.stringify(props));
    }
  });

  test("an administrator may do everything, whatever the flags; the others only what the flags of tasks give", () => {
    const all = { "tasks.readAll": true, "tasks.editAll": true, "tasks.complete": true };
    for (const flags of [{}, all, { "tasks.readAll": false, "tasks.editAll": false, "tasks.complete": false }]) {
      assert.equal(canOf({ role: "administrator", ...flags }), EVERYTHING, JSON.stringify(flags));
      assert.equal(canOf({ role: "administrator", ...flags }), EVERYTHING, `the old value: ${JSON.stringify(flags)}`);
    }
    for (const role of ["employee", "visitor", "employee", "visitor"]) {
      assert.equal(canOf({ role }), null, `${role} without flags does not get in`);
      assert.equal(canOf({ role, "tasks.readAll": true }), { edit: false, complete: false, assignable: false, admin: false }, `${role}: readAll only sees`);
      assert.equal(canOf({ role, "tasks.complete": true }), { edit: false, complete: true, assignable: true, admin: false }, `${role}: complete alone also reads`);
      assert.equal(canOf({ role, "tasks.editAll": true }), { edit: true, complete: true, assignable: false, admin: false }, `${role}: editAll alone also reads and completes, but is not in charge`);
      assert.equal(canOf({ role, ...all }), { edit: true, complete: true, assignable: true, admin: false }, `${role}: no flag makes an administrator`);
      // Only the boolean true grants, and only a flag of this app.
      for (const flags of [
        { "plataform.readAll": true }, { "finance.editAll": true }, { "hub.readAll": true }, { "hml-plataform.editAll": true },
        { "tasks.readAll": false }, { "tasks.readAll": "true" }, { "tasks.editAll": 1 }, { "tasks.complete": "yes" }, { "tasks.readAll": null },
        { tasks: { readAll: true } }, { "tasks.ReadAll": true }, { "tasks.admin": true }, { "Tasks.readAll": true },
      ]) assert.equal(canOf({ role, ...flags }), null, `${role}: ${JSON.stringify(flags)}`);
    }
    for (const props of [{ "tasks.editAll": true }, { role: "aprovador", "tasks.editAll": true }, { role: "owner", ...all }, null]) {
      assert.equal(canOf(props), null, `no valid role: ${JSON.stringify(props)}`);
    }
  });

  chancela("the front page sends a signed-out person to Chancela and takes them back in with the code", async (app, fake) => {
    fake.users.set(ANA, { active: true, props: { role: "administrator" } });

    const first = await app.fetch("/");
    assert.equal(first.status, 302);
    const login = new URL(first.headers.get("Location") ?? "");
    assert.equal([login.origin, login.pathname], [URL_, "/auth/app/start"]);
    const back = new URL(login.searchParams.get("return") ?? "");
    const state = back.searchParams.get("s") ?? "";
    assert.equal(back.pathname, "/");
    assert.equal(cookiesOf(first), [`tm_login=${state}`]);
    assert(state.length === 43, "a fresh random state");

    // Chancela sends the person back with a one-time code.
    fake.codes.set("one-time-code-0000000000", ANA);
    const returned = await app.fetch(`/?s=${state}&chancela_code=one-time-code-0000000000`, { headers: { Cookie: `tm_login=${state}` } });
    assert.equal([returned.status, returned.headers.get("Location")], [302, "/"]);
    const session = cookiesOf(returned).find((pair) => pair.startsWith("chancela_app_session="))!;
    assert(returned.headers.getSetCookie().some((line) => line.startsWith("tm_login=;")), "the state is used up");

    const board = await app.fetch("/", { headers: { Cookie: session } });
    assert.equal(board.status, 200);
    assert((await board.text()).includes("/assets/app.js"));
    assert((board.headers.get("Content-Security-Policy") ?? "").includes("frame-ancestors 'none'"));
    assert.equal((await get(app, "/api/board", session)).me, { id: ANA, role: "administrator", username: "ana", email: ANA, can: EVERYTHING });

    // A code that reaches another browser (no matching state) is not traded: that person signs in as themselves.
    fake.codes.set("one-time-code-1111111111", ANA);
    for (const headers of [{}, { Cookie: "tm_login=someone-elses-state-00000" }, { Cookie: "tm_login=" }] as Record<string, string>[]) {
      const planted = await app.fetch(`/?s=${state}&chancela_code=one-time-code-1111111111`, { headers });
      assert.equal([planted.status, new URL(planted.headers.get("Location") ?? "").origin], [302, URL_]);
      assert(!cookiesOf(planted).some((pair) => pair.startsWith("chancela_app_session=")));
    }
    assert(fake.codes.has("one-time-code-1111111111"), "the planted code was never sent to Chancela");

    // Signing out of this app drops its cookie; the page after it does not sign in again by itself.
    const out = await post(app, "/api/logout", undefined, session);
    assert.equal(out.status, 204);
    assert(out.headers.getSetCookie()[0].startsWith("chancela_app_session=; "));
    const bye = await app.fetch("/signed-out");
    assert.equal(bye.status, 200);
    assert((await bye.text()).includes(`${URL_}/me`));
    for (const gone of ["/login", "/setup", "/convite", "/admin-invite", "/saiu"]) assert.equal((await app.fetch(gone)).status, 404, gone);
  });

  chancela("access follows Chancela at once: signed out, deactivated or without a valid role", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrator");
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 200);
    assert.equal((await app.fetch("/api/board")).status, 401);
    assert.equal((await post(app, "/api/cards", { title: "x" })).status, 401);
    const foreign = await app.fetch("/api/cards", { method: "POST", headers: { Cookie: ana, Origin: "https://evil.example" }, body: JSON.stringify({ title: "x" }) });
    assert.equal(foreign.status, 403);

    // Demoted in Chancela: the very next request is a common user.
    fake.users.get(ANA)!.props = { role: "employee", ...COMPLETE };
    assert.equal((await get(app, "/api/board", ana)).me.role, "employee");
    assert.equal((await post(app, "/api/columns", { name: "X" }, ana)).status, 403);

    // A valid role, but no flag of this app: no access, and the front page names the flags.
    for (const props of [{ role: "employee" }, { role: "visitor", "plataform.readAll": true, "finance.editAll": true }, { role: "visitor", "tasks.readAll": "true" }]) {
      fake.users.get(ANA)!.props = props;
      const refused = await app.fetch("/api/board", { headers: { Cookie: ana } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ROLE"], JSON.stringify(props));
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403);
      const html = await page.text();
      assert(html.includes(ANA) && html.includes("<code>tasks.readAll</code>") && !html.includes("app.js"));
    }

    // No valid role: no access, and the front page says why instead of looping.
    for (const props of [{}, { role: "manager" }, { role: "aprovador", "tasks.editAll": true }, { role: "Employee", "tasks.editAll": true }]) {
      fake.users.get(ANA)!.props = props;
      const refused = await app.fetch("/api/board", { headers: { Cookie: ana } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ROLE"]);
      const page = await app.fetch("/", { headers: { Cookie: ana } });
      assert.equal(page.status, 403);
      const html = await page.text();
      assert(html.includes(ANA) && html.includes("<code>role</code>") && !html.includes("app.js"));
    }

    fake.users.get(ANA)!.props = { role: "employee", ...COMPLETE };
    fake.users.get(ANA)!.active = false;
    assert.equal((await app.fetch("/api/board", { headers: { Cookie: ana } })).status, 401);
    const again = await app.fetch("/", { headers: { Cookie: ana } });
    assert.equal([again.status, new URL(again.headers.get("Location") ?? "").origin], [302, URL_], "back to Chancela's sign-in");
  });

  chancela("without the secrets, the front page explains how to set Chancela up", async (app, fake) => {
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    const html = await page.text();
    for (const expected of ["CHANCELA_URL", "CHANCELA_API_KEY", "<code>role</code>", "<code>administrator</code>", "<code>employee</code>", "<code>visitor</code>", "List users", "Variables and Secrets", "Task Manager"]) {
      assert(html.includes(expected), expected);
    }
    assert(/Sites of this app, add <code>https?:\/\/[^<]+<\/code>/.test(html), "it shows this app's own address to register");
    assert(html.includes('<img class="logo on-light" src="/label/logo.svg"') && html.includes('href="/label/theme.css"'), "with the brand from the label folder");
    const refused = await app.fetch("/api/board");
    assert.equal([refused.status, ((await refused.json()) as Json).error.code], [503, "CHANCELA_NOT_CONFIGURED"]);
    assert.equal(fake.calls, [], "nothing is sent anywhere");
  }, {});

  chancela("a secret in the wrong form counts as missing, by name", async (app, fake) => {
    const html = await (await app.fetch("/")).text();
    assert(html.includes("Not set up yet: <code>CHANCELA_URL</code> and <code>CHANCELA_API_KEY</code>"));
    assert(!html.includes("not-a-credential") && !html.includes("plain.example"), "never a value");
    assert.equal(fake.calls, []);
  }, { CHANCELA_URL: "http://plain.example", CHANCELA_API_KEY: "not-a-credential" });

  chancela("a credential Chancela refuses, or a site it does not know, shows the guide; Chancela down says so", async (app, fake) => {
    const refused = await app.fetch("/");
    assert.equal(refused.status, 503);
    const html = await refused.text();
    assert(html.includes("<b>Reason:</b> Chancela refused this app&#39;s credential"), "it names the credential as the reason");
    assert(!html.includes("refused this app&#39;s address"), "and not the site");
    const api = await app.fetch("/api/board", { headers: { Cookie: signIn(fake, ANA, "employee") } });
    const error = ((await api.json()) as Json).error;
    assert.equal([api.status, error.code], [503, "CHANCELA_REFUSED"]);
    assert(error.message.includes("refused this app's credential"));
  }, { ...secrets, CHANCELA_API_KEY: "chk_anotheranotheranotheranotheranotheranoth" });

  chancela("a site not registered in Chancela shows the guide, and Chancela down says so", async (app, fake) => {
    fake.origins = ["https://somewhere-else.example"];
    const unknown = await app.fetch("/");
    assert.equal(unknown.status, 503);
    const html = await unknown.text();
    assert(html.includes("<b>Reason:</b> Chancela accepted the credential, but refused this app&#39;s address"), "it names the site as the reason");
    assert(/The refused address was <code>https?:\/\/[^<]+<\/code>/.test(html), "and shows the address that was refused");
    assert(!html.includes("refused this app&#39;s credential"), "and not the credential");

    fake.origins = [];
    fake.down = true;
    const down = await app.fetch("/");
    assert.equal(down.status, 503);
    assert((await down.text()).includes("Chancela is down"));
    const api = await app.fetch("/api/board", { headers: { Cookie: signIn(fake, ANA, "employee") } });
    assert.equal([api.status, ((await api.json()) as Json).error.code], [503, "CHANCELA_UNAVAILABLE"]);
  });

  chancela("behind a domain that only forwards, PUBLIC_ORIGIN is the address this app tells Chancela and expects from browsers", async (app, fake) => {
    fake.origins = ["https://tasks.example.com"];
    const first = await app.fetch("/");
    assert.equal(first.status, 302);
    const back = new URL(new URL(first.headers.get("Location") ?? "").searchParams.get("return") ?? "");
    assert.equal(back.origin, "https://tasks.example.com");
    assert(first.headers.getSetCookie()[0].endsWith("; Secure"), "the public address is https");

    // The browser sends the public address as Origin; the address the server sees is no longer accepted.
    const ana = signIn(fake, ANA, "administrator");
    const send = (origin: string) => app.fetch("/api/cards", { method: "POST", headers: { Cookie: ana, Origin: origin }, body: JSON.stringify({ title: "x" }) });
    assert.equal((await send("https://tasks.example.com")).status, 201);
    assert.equal((await send("https://evil.example")).status, 403);

    // When Chancela does not know that address, the page names it as the one refused.
    fake.origins = ["https://somewhere-else.example"];
    assert((await (await app.fetch("/")).text()).includes("The refused address was <code>https://tasks.example.com</code>"));
  }, { ...secrets, PUBLIC_ORIGIN: "https://tasks.example.com/" });

  chancela("a PUBLIC_ORIGIN that is not just a site is reported by name, and nothing is sent", async (app, fake) => {
    const page = await app.fetch("/");
    assert.equal(page.status, 503);
    const html = await page.text();
    assert(html.includes("Not set up yet: <code>PUBLIC_ORIGIN</code>") && !html.includes("tasks.example.com/board"), "by name, never the value");
    assert.equal(fake.calls, []);
  }, { ...secrets, PUBLIC_ORIGIN: "https://tasks.example.com/board" });

  chancela("API mode: a personal token made in Chancela acts as its owner", async (app, fake) => {
    const cookie = signIn(fake, ANA, "administrator");
    signIn(fake, BIA, "employee", COMPLETE);
    const admin = `cht_${"a".repeat(43)}`, basic = `cht_${"b".repeat(43)}`;
    fake.apiTokens.set(admin, ANA).set(basic, BIA);
    const call = (token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
      app.fetch(path, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

    assert.equal(((await (await call(basic, "GET", "/api/board")).json()) as Json).me, { id: BIA, role: "employee", username: "bia", email: BIA, can: { edit: false, complete: true, assignable: true, admin: false } });
    assert.equal((await call(basic, "POST", "/api/cards", { title: "From the API" })).status, 403, "the token has its owner's role");
    const made = await call(admin, "POST", "/api/cards", { title: "From the API", ownerId: BIA });
    assert.equal(made.status, 201);
    const { card } = (await made.json()) as Json;
    assert.equal((await call(basic, "PATCH", `/api/cards/${card.id}`, { col: "done" })).status, 200, "and may complete a task, like its owner");
    assert.equal((await call(basic, "DELETE", `/api/cards/${card.id}`)).status, 403);
    assert.equal((await call(admin, "DELETE", `/api/cards/${card.id}`)).status, 200);

    // A bad token never falls back to the cookie, and other kinds of token are not accepted.
    for (const bad of [`cht_${"z".repeat(43)}`, "cht_short", "mjc_" + "a".repeat(43), KEY, "session-token-of-ana-0000"]) {
      const refused = await call(bad, "GET", "/api/board", undefined, { Cookie: cookie });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [401, "INVALID_TOKEN"], bad);
    }
    assert(!fake.calls.some((line) => line.includes("sessions/resolve")), "an API token is never sent as a session");

    fake.apiTokens.delete(basic); // revoked in Chancela
    assert.equal((await call(basic, "GET", "/api/board")).status, 401);
    fake.users.get(ANA)!.active = false;
    assert.equal((await call(admin, "GET", "/api/board")).status, 401);
  });

  chancela("the people who can be put in charge are the administrators and who has tasks.complete", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrator");
    signIn(fake, BIA, "employee", COMPLETE);
    fake.users.set("caio@example.com", { active: true, props: {} }); // no role: not a person here
    fake.users.set("dani@example.com", { active: false, props: { role: "employee", ...COMPLETE } });
    fake.users.set("edu@example.com", { active: true, props: { role: "employee", ...COMPLETE } });
    fake.users.set("fabi@example.com", { active: true, props: { role: "visitor", "tasks.readAll": true } }); // only sees the board: cannot be in charge
    fake.users.set("gil@example.com", { active: true, props: { role: "aprovador", ...COMPLETE } }); // no valid role
    fake.users.set("hugo@example.com", { active: true, props: { role: "employee", "tasks.editAll": true } }); // edits, but is not in charge
    fake.users.set("ivo@example.com", { active: true, props: { role: "employee" } }); // no flag: no access
    fake.users.set("joana@example.com", { active: true, props: { role: "visitor", "tasks.complete": "true" } }); // not a boolean

    const board = await get(app, "/api/board", ana);
    assert.equal(board.chancela, { url: URL_, listed: true });
    assert.equal(board.people.map((p: Json) => [p.id, p.username, p.role, p.status]), [
      [ANA, "ana", "admin", "active"], [BIA, "bia", "basic", "active"], ["edu@example.com", "edu", "basic", "active"],
    ]);
    // Someone who never opened the board can be put in charge; someone without access cannot.
    const { card } = (await (await post(app, "/api/cards", { title: "Task", ownerIds: ["edu@example.com", BIA] }, ana)).json()) as Json;
    assert.equal(card.ownerIds, ["edu@example.com", BIA]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "dani@example.com" }, ana)).status, 422);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "caio@example.com" }, ana)).status, 422);
    for (const email of ["fabi@example.com", "gil@example.com", "hugo@example.com", "ivo@example.com", "joana@example.com"]) {
      assert.equal((await post(app, "/api/cards", { title: "x", ownerId: email }, ana)).status, 422, email);
    }

    // The copy is refreshed at most once a minute: polling the board does not list again.
    const lists = () => fake.calls.filter((line) => line === "GET /api/v1/users").length;
    const before = lists();
    await get(app, "/api/board", ana);
    assert.equal(lists(), before);

    // Someone who loses access stays on their tasks, shown as without access, and cannot be added to new ones.
    // (An unknown e-mail makes the app take a fresh look at Chancela before refusing.)
    fake.users.get("edu@example.com")!.active = false;
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "nobody@example.com" }, ana)).status, 422);
    assert(lists() > before);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: "edu@example.com" }, ana)).status, 422);
    const after = await get(app, "/api/board", ana);
    assert.equal(after.people.find((p: Json) => p.id === "edu@example.com").status, "disabled");
    assert.equal(after.cards[0].ownerIds, ["edu@example.com", BIA]);
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["edu@example.com"] }, ana, "PATCH")).status, 200, "already in charge: may stay");
  });

  chancela("without the power to list users, the board knows only who has opened it", async (app, fake) => {
    fake.canList = false;
    const ana = signIn(fake, ANA, "administrator");
    const bia = signIn(fake, BIA, "employee", COMPLETE);
    let board = await get(app, "/api/board", ana);
    assert.equal([board.chancela.listed, board.people.map((p: Json) => p.id)], [false, [ANA]]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: BIA }, ana)).status, 422);
    await get(app, "/api/board", bia);
    board = await get(app, "/api/board", ana);
    assert.equal(board.people.map((p: Json) => p.id), [ANA, BIA]);
    assert.equal((await post(app, "/api/cards", { title: "x", ownerId: BIA }, ana)).status, 201);
  });

  chancela("administrators do everything on tasks and columns", async (app, fake) => {
    const admin = signIn(fake, ANA, "administrator");
    signIn(fake, BIA, "employee", COMPLETE);
    const user = { id: BIA }, ana = { id: ANA };

    const created = await post(app, "/api/cards", { title: "Review the contract", prio: "high", ownerId: user.id }, admin);
    assert.equal(created.status, 201);
    const { card } = (await created.json()) as Json;
    assert.equal([card.col, card.prio, card.ownerId, card.version, card.doneAt], ["todo", "high", user.id, 1, 0]);
    assert.equal((await post(app, "/api/cards", { title: "" }, admin)).status, 422);
    assert.equal((await post(app, "/api/cards", { title: "x", prio: "urgent" }, admin)).status, 422);

    assert.equal((await post(app, `/api/cards/${card.id}`, { version: 1, due: "2030-01-31", topic: "Legal" }, admin, "PATCH")).status, 200);
    assert.equal((await post(app, `/api/cards/${card.id}/comments`, { text: "Looked at it today." }, admin)).status, 201);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: true }, admin)).status, 200);
    assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: false }, admin)).status, 200);
    const copy = ((await (await post(app, `/api/cards/${card.id}/duplicate`, undefined, admin)).json()) as Json).card;
    assert.equal([copy.title, copy.due, copy.topic, copy.ownerId], ["Review the contract (copy)", "2030-01-31", "Legal", user.id]);

    // Several people in charge: ownerIds holds them all, ownerId the first one.
    const many = (await (await post(app, `/api/cards/${card.id}`, { ownerIds: [user.id, ana.id] }, admin, "PATCH")).json()) as Json;
    assert.equal([many.card.ownerIds, many.card.ownerId], [[user.id, ana.id], user.id]);
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["nobody@example.com"] }, admin, "PATCH")).status, 422);
    fake.users.set("caio@example.com", { active: true, props: { role: "employee", ...COMPLETE } });
    assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["Caio@Example.com"] }, admin, "PATCH")).status, 200, "someone new in Chancela can be put in charge at once");
    await post(app, `/api/cards/${card.id}`, { ownerIds: [user.id, ana.id] }, admin, "PATCH");
    const none = (await (await post(app, `/api/cards/${card.id}`, { ownerIds: [] }, admin, "PATCH")).json()) as Json;
    assert.equal([none.card.ownerIds, none.card.ownerId], [[], null]);

    const log = (await get(app, `/api/cards/${card.id}/log`, admin)).log as Json[];
    assert.equal(log.map((l) => [l.k, l.m, l.by]).reverse(), [
      ["a", "created the task", "ana"],
      ["a", "set the due date to 2030-01-31; set the topic Legal", "ana"],
      ["c", "Looked at it today.", "ana"],
      ["a", "archived it", "ana"],
      ["a", "unarchived it", "ana"],
      ["a", "set the people in charge: bia, ana", "ana"],
      ["a", "set the person in charge: caio", "ana"],
      ["a", "set the people in charge: bia, ana", "ana"],
      ["a", "removed the people in charge", "ana"],
    ]);

    assert.equal((await post(app, `/api/cards/${copy.id}`, undefined, admin, "DELETE")).status, 200);
    assert.equal((await post(app, `/api/cards/${copy.id}`, undefined, admin, "DELETE")).status, 404);
    assert.equal((await get(app, "/api/board", admin)).cards.length, 1);
  });

  chancela("each flag of tasks gives only what is its own; without one, nobody gets in", async (app, fake) => {
    const admin = signIn(fake, ANA, "administrator");
    const { card } = (await (await post(app, "/api/cards", { title: "Review the contract" }, admin)).json()) as Json;
    const forbidden = async (response: Response, why: string) => assert.equal([response.status, ((await response.json()) as Json).error.code], [403, "FORBIDDEN"], why);
    const patch = (cookie: string, body: unknown) => post(app, `/api/cards/${card.id}`, body, cookie, "PATCH");
    // What only tasks.editAll (and administrator) may do.
    const edits = (cookie: string): [string, () => Promise<Response>][] => [
      ["create", () => post(app, "/api/cards", { title: "x" }, cookie)],
      ["edit", () => patch(cookie, { title: "Another title" })],
      ["move elsewhere", () => patch(cookie, { col: "doing" })],
      ["complete and edit at once", () => patch(cookie, { col: "done", title: "Another title" })],
      ["comment", () => post(app, `/api/cards/${card.id}/comments`, { text: "Hi" }, cookie)],
      ["archive", () => post(app, `/api/cards/${card.id}/archive`, { archived: true }, cookie)],
      ["duplicate", () => post(app, `/api/cards/${card.id}/duplicate`, undefined, cookie)],
      ["archive done", () => post(app, "/api/archive-done", undefined, cookie)],
    ];
    // What only an administrator may do.
    const adminOnly = (cookie: string): [string, () => Promise<Response>][] => [
      ["delete", () => post(app, `/api/cards/${card.id}`, undefined, cookie, "DELETE")],
      ["new column", () => post(app, "/api/columns", { name: "Blocked" }, cookie)],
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

    for (const role of ["employee", "visitor"]) {
      // tasks.readAll: sees the board, changes nothing, and is not someone to put in charge.
      const reader = signIn(fake, "vera@example.com", role, { "tasks.readAll": true });
      await reads(reader, `${role} readAll`);
      assert.equal((await get(app, "/api/board", reader)).me.can, { edit: false, complete: false, assignable: false, admin: false });
      for (const [why, run] of [...edits(reader), ...adminOnly(reader)]) await forbidden(await run(), `${role} readAll: ${why}`);
      await forbidden(await patch(reader, { col: "done" }), `${role} readAll: complete`);
      assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["vera@example.com"] }, admin, "PATCH")).status, 422, `${role} readAll: not in charge`);

      // tasks.complete alone: also reads, completes and may be in charge; it does not create, edit or move.
      const completer = signIn(fake, "caio@example.com", role, { "tasks.complete": true });
      await reads(completer, `${role} complete`);
      for (const [why, run] of [...edits(completer), ...adminOnly(completer)]) await forbidden(await run(), `${role} complete: ${why}`);
      assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["caio@example.com"] }, admin, "PATCH")).status, 200, `${role} complete: may be in charge`);
      const done = await patch(completer, { col: "done" });
      assert.equal(done.status, 200);
      assert(((await done.json()) as Json).card.doneAt > 0);
      await forbidden(await patch(completer, { col: "todo" }), `${role} complete: reopen`);
      const log = (await get(app, `/api/cards/${card.id}/log`, completer)).log as Json[];
      assert.equal([log[0].m, log[0].by], ['moved it to "Done"', "caio"]);
      assert.equal((await post(app, `/api/cards/${card.id}`, { col: "todo", ownerIds: [] }, admin, "PATCH")).status, 200);

      // tasks.editAll alone: also reads and does every edit, but deletes nothing, touches no column, imports nothing.
      const editor = signIn(fake, "edu@example.com", role, { "tasks.editAll": true });
      await reads(editor, `${role} editAll`);
      for (const [why, run] of adminOnly(editor)) await forbidden(await run(), `${role} editAll: ${why}`);
      assert.equal((await post(app, `/api/cards/${card.id}`, { ownerIds: ["edu@example.com"] }, admin, "PATCH")).status, 422, `${role} editAll alone: not in charge`);
      const made = (await (await post(app, "/api/cards", { title: "New", ownerIds: ["caio@example.com"] }, editor)).json()) as Json;
      assert.equal([made.card.title, made.card.ownerIds], ["New", ["caio@example.com"]]);
      for (const body of [{ title: "Another title" }, { col: "doing" }, { col: "done" }, { col: "todo", title: "Review the contract" }]) {
        assert.equal((await patch(editor, body)).status, 200, `${role} editAll: ${JSON.stringify(body)}`);
      }
      assert.equal((await post(app, `/api/cards/${card.id}/comments`, { text: "Hi" }, editor)).status, 201);
      assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: true }, editor)).status, 200);
      assert.equal((await post(app, `/api/cards/${card.id}/archive`, { archived: false }, editor)).status, 200);
      const copy = (await (await post(app, `/api/cards/${made.card.id}/duplicate`, undefined, editor)).json()) as Json;
      assert.equal(copy.card.title, "New (copy)");
      assert.equal((await post(app, "/api/archive-done", undefined, editor)).status, 200);
      for (const id of [made.card.id, copy.card.id]) assert.equal((await post(app, `/api/cards/${id}`, undefined, admin, "DELETE")).status, 200);

      // No flag of tasks, a flag of another app, or a flag that is not the boolean true: no access at all.
      for (const flags of [{}, { "plataform.readAll": true }, { "finance.editAll": true, "hub.readAll": true }, { "tasks.readAll": false }, { "tasks.readAll": "true" }, { "tasks.editAll": 1 }, { "tasks.complete": "true" }]) {
        const nobody = signIn(fake, "zeca@example.com", role, flags);
        for (const [why, run] of [["board", () => app.fetch("/api/board", { headers: { Cookie: nobody } })], ["export", () => app.fetch("/api/export", { headers: { Cookie: nobody } })], ...edits(nobody), ...adminOnly(nobody)] as [string, () => Promise<Response>][]) {
          const refused = await run();
          assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ROLE"], `${role} ${JSON.stringify(flags)}: ${why}`);
        }
      }
    }

    // No role, the old aprovador or an unknown role: no access, whatever the flags.
    for (const props of [{ "tasks.editAll": true }, { role: "aprovador", "tasks.editAll": true, "tasks.complete": true }, { role: "boss", "tasks.readAll": true }]) {
      fake.users.set("zeca@example.com", { active: true, props });
      const refused = await app.fetch("/api/board", { headers: { Cookie: signIn(fake, "zeca@example.com", undefined, props) } });
      assert.equal([refused.status, ((await refused.json()) as Json).error.code], [403, "NO_ROLE"], JSON.stringify(props));
    }

    // An administrator with every flag off still does everything.
    const boss = signIn(fake, "rui@example.com", "administrator", { "tasks.readAll": false, "tasks.editAll": false, "tasks.complete": false });
    assert.equal((await get(app, "/api/board", boss)).me.can, EVERYTHING);
    assert.equal((await post(app, "/api/columns", { name: "Blocked" }, boss)).status, 201);
    assert.equal((await post(app, `/api/cards/${card.id}`, undefined, boss, "DELETE")).status, 200);
  });

  chancela("the last column is done, and edits by two people do not overwrite each other", async (app, fake) => {
    const cookie = signIn(fake, ANA, "administrator");
    const patch = (id: string, body: unknown) => post(app, `/api/cards/${id}`, body, cookie, "PATCH");
    const { card } = (await (await post(app, "/api/cards", { title: "Task", checklist: [{ text: "a", done: true }, { text: "b" }] }, cookie)).json()) as Json;

    // Same number of items and of done items, different content: it must still be saved.
    const swapped = ((await (await patch(card.id, { version: 1, checklist: [{ text: "a" }, { text: "c", done: true }] })).json()) as Json).card;
    assert.equal(swapped.checklist.map((i: Json) => [i.text, i.done]), [["a", false], ["c", true]]);

    const stale = await patch(card.id, { version: 1, title: "Old title" });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as Json).card.title, "Task");

    const moved = ((await (await patch(card.id, { col: "done" })).json()) as Json).card;
    assert(moved.doneAt > 0, "entering the last column marks it done");
    assert.equal(((await (await patch(card.id, { col: "doing" })).json()) as Json).card.doneAt, 0);
    assert.equal((await patch(card.id, { col: "nope" })).status, 422);

    // A new column goes before the last one, so "done" stays where it was.
    assert.equal((await post(app, "/api/columns", { name: "Blocked", wip: 200 }, cookie)).status, 201);
    let board = await get(app, "/api/board", cookie);
    assert.equal(board.columns.map((c: Json) => c.name), ["To do", "In progress", "In review", "Blocked", "Done"]);
    assert.equal(board.columns[3].wip, 99);

    // Reordering changes which column is last, and the done marks follow.
    await patch(card.id, { col: "review" });
    await post(app, "/api/columns/done/move", { direction: -1 }, cookie);
    await post(app, "/api/columns/done/move", { direction: -1 }, cookie);
    await post(app, `/api/columns/${board.columns[3].id}/move`, { direction: -1 }, cookie);
    board = await get(app, "/api/board", cookie);
    assert.equal(board.columns.map((c: Json) => c.name), ["To do", "In progress", "Done", "Blocked", "In review"]);
    assert(board.cards[0].doneAt > 0, "the task is now in the last column");

    assert.equal(((await (await post(app, "/api/columns/review", undefined, cookie, "DELETE")).json()) as Json).error.code, "COLUMN_NOT_EMPTY");
    assert.equal((await post(app, "/api/archive-done", undefined, cookie)).status, 200);
    assert.equal((await get(app, "/api/board", cookie)).cards[0].archived, true);
    assert.equal((await post(app, "/api/columns/todo", undefined, cookie, "DELETE")).status, 200);
  });

  // The move from accounts kept here to people from Chancela, on a database that already has data.
  chancela("the board is exported as JSON and imported back as new tasks", async (app, fake) => {
    const ana = signIn(fake, ANA, "administrator");
    const bia = signIn(fake, BIA, "employee", COMPLETE);
    await get(app, "/api/board", bia);
    const made = (await (await post(app, "/api/cards", { title: "Contract", desc: "Review it", col: "review", prio: "high", due: "2030-01-31", topic: "Legal", ownerIds: [BIA], checklist: [{ text: "Read", done: true }] }, ana)).json()) as Json;
    await post(app, `/api/cards/${made.card.id}/comments`, { text: "Urgent" }, ana);
    await post(app, "/api/cards", { title: "Old one", col: "done" }, ana);
    await post(app, "/api/archive-done", undefined, ana);

    // Anyone who sees the board can export it; the file is a download.
    const exported = await app.fetch("/api/export", { headers: { Cookie: bia } });
    assert.equal(exported.status, 200);
    assert((exported.headers.get("Content-Disposition") ?? "").startsWith('attachment; filename="task-manager-'));
    const file = (await exported.json()) as Json;
    assert.equal([file.app, file.version, file.columns.length, file.cards.length], ["task-manager", 1, 4, 2]);
    const contract = file.cards.find((c: Json) => c.title === "Contract");
    assert.equal([contract.colName, contract.prio, contract.due, contract.topic, contract.ownerIds, contract.comments.map((c: Json) => [c.by, c.text])], ["In review", "high", "2030-01-31", "Legal", [BIA], [[ANA, "Urgent"]]]);

    // Only administrators import, and a file that is not an export changes nothing.
    assert.equal((await post(app, "/api/import", file, bia)).status, 403);
    assert.equal((await post(app, "/api/import", { tasks: [] }, ana)).status, 422);
    const bad = await post(app, "/api/import", { cards: [{ title: "Good" }, { title: "Bad", prio: "urgent" }] }, ana);
    assert.equal(bad.status, 422);
    assert((((await bad.json()) as Json).error.fields.cards as string).startsWith("Task 2 of the file"));
    assert.equal((await get(app, "/api/board", ana)).cards.length, 2);

    // The column is found by name when its id is unknown; someone without access is left out.
    contract.col = "another-board-id";
    contract.ownerIds = [BIA, "gone@example.org"];
    const imported = await post(app, "/api/import", file, ana);
    assert.equal([imported.status, (await imported.json()) as Json], [201, { imported: 2, ownersDropped: 1 }]);
    const board = await get(app, "/api/board", ana);
    assert.equal(board.cards.length, 4);
    const copy = board.cards.find((c: Json) => c.title === "Contract" && c.id !== made.card.id);
    assert.equal([copy.col, copy.prio, copy.due, copy.topic, copy.ownerIds, copy.checklist.map((i: Json) => [i.text, i.done]), copy.comments, copy.archived], ["review", "high", "2030-01-31", "Legal", [BIA], [["Read", true]], 1, false]);
    const old = board.cards.find((c: Json) => c.title === "Old one" && c.archived && c.id !== made.card.id && c.createdAt === copy.createdAt);
    assert(old && old.col === "done" && old.doneAt > 0, "archived and done come back as such");
    const history = (await get(app, `/api/cards/${copy.id}/log`, ana)).log;
    assert.equal(history.map((e: Json) => [e.k, e.by, e.m]), [["c", "ana (imported)", "Urgent"], ["a", "ana", "imported the task from a file"]]);

    // A file exported by the first versions of this app, with `tema` and Portuguese priorities, still imports.
    const older = await post(app, "/api/import", { cards: [{ title: "From an old file", prio: "baixa", tema: "Legal" }] }, ana);
    assert.equal(older.status, 201);
    const fromOld = (await get(app, "/api/board", ana)).cards.find((c: Json) => c.title === "From an old file");
    assert.equal([fromOld.prio, fromOld.topic], ["low", "Legal"]);
  });

  test("existing tasks keep their people (old ids become e-mails, the accounts are dropped) and move to English", async () => {
    // Node's own SQLite, named this way because the sandbox has no types for Node's modules.
    const { DatabaseSync } = (await import(["node", "sqlite"].join(":"))) as { DatabaseSync: new (path: string) => Sqlite };
    const sqlite = new DatabaseSync(":memory:");
    const run = (sql: string, params: SqlParam[]) =>
      sqlite.prepare(sql).all(...params.map((value) => (typeof value === "boolean" ? Number(value) : value))).map((row) => ({ ...(row as object) })) as Record<string, never>[];
    const db: Database = {
      query: async (sql: string, ...params: SqlParam[]) => run(sql, params) as never,
      batch: async (statements) => statements.map(([sql, ...params]) => run(sql, params)),
    };
    const databases: Databases = {
      open: (_id, migrations) => {
        const moved = migrations.findIndex((sql) => sql.includes("CREATE TABLE people"));
        for (const sql of migrations.slice(0, moved)) sqlite.exec(sql);
        sqlite.exec(`
          INSERT INTO users (id, role, username, email, status, created_at, updated_at) VALUES
            ('adm_1', 'admin', 'ana', 'Ana@Example.com', 'active', 1, 1), ('usr_2', 'basic', 'bia', 'bia@example.com', 'disabled', 1, 1);
          INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('h', 'adm_1', 1, 2);
          INSERT INTO cards (id, title, col, pos, owner_id, owners, created_by, created_at, updated_at) VALUES
            ('c1', 'Two people', 'todo', 1000, 'usr_2', '["usr_2","adm_1"]', 'adm_1', 1, 1),
            ('c2', 'Nobody', 'todo', 2000, NULL, '[]', 'usr_gone', 1, 1);
          -- data of the first versions: Portuguese priorities, the field tema, the old default column names
          UPDATE cards SET prio = 'alta', tema = 'Jurídico' WHERE id = 'c1';
          UPDATE columns SET name = 'Feito' WHERE id = 'done';
          INSERT INTO card_log (card_id, at, by, kind, msg) VALUES ('c1', 1, 'adm_1', 'a', 'criou a tarefa');
          INSERT INTO card_log (card_id, at, by, kind, msg, by_name) VALUES ('c2', 1, 'usr_gone', 'a', 'criou a tarefa', 'caio');
        `);
        for (const sql of migrations.slice(moved)) sqlite.exec(sql);
        return db;
      },
    };
    openDb(databases);

    assert.equal(await db.query("SELECT id, owner_id, owners, created_by, prio, topic FROM cards ORDER BY id"), [
      { id: "c1", owner_id: BIA, owners: `["${BIA}","${ANA}"]`, created_by: ANA, prio: "high", topic: "Jurídico" },
      { id: "c2", owner_id: null, owners: "[]", created_by: "usr_gone", prio: "medium", topic: "" },
    ]);
    // The default columns get English names; one that was renamed keeps its name.
    assert.equal((await db.query<{ name: string }>("SELECT name FROM columns ORDER BY pos")).map((c) => c.name), ["To do", "In progress", "In review", "Feito"]);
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
