import type { Server } from "../deps/server.ts";
import { clearCookie, REFUSALS, SESSION_COOKIE, sessionToken } from "./auth.ts";
import { ChancelaError, chancelaUrl, configProblems, resolveSession, type Refusal, type Session } from "./chancela.ts";
import type { Ctx } from "./http.ts";
import { cookie, escape, ownOrigin, page, redirect } from "./http.ts";
import { randomToken, safeEqual } from "./ids.ts";
import { label } from "./label.ts";

// Pages are answered by routes, not served from public/, because only a route can send
// the security headers. They hold no inline script: scripts and styles are files in
// public/assets/.
//
// There is no sign-in page here. `/` asks Chancela who the browser is and either shows
// the board or sends the person to sign in there (see docs/signin.md in Chancela).

/** The logo, in a light and a dark version: the stylesheet shows the one that matches the theme. */
const LOGO = `<img class="logo on-light" src="${escape(label.logo)}" alt="${escape(label.logoAlt)}">
<img class="logo on-dark" src="${escape(label.logoDark)}" alt="${escape(label.logoAlt)}">`;
const BRAND = `<div class="brand">${LOGO}<span class="prod">${escape(label.name)}</span></div>`;

function document(title: string, script: string | null, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="application-name" content="${escape(label.name)}">
<title>${escape(title)}</title>
<link rel="icon" href="${escape(label.favicon)}" type="image/svg+xml">
<link rel="stylesheet" href="/assets/app.css">
<link rel="stylesheet" href="/label/theme.css">
${script ? `<script type="module" src="/assets/${script}"></script>` : ""}
</head>
${body}
</html>`;
}

/** A centered card with the logo and a message: no script, no data from the database. `html` is trusted markup. */
function notice(title: string, html: string, status = 200, wide = false): Response {
  return page(document(`${title} · ${label.name}`, null, `<body class="center">
<main class="sheet${wide ? " guide" : ""}">
  ${BRAND}
  <h1>${escape(title)}</h1>
  ${html}
</main>
</body>`), status);
}

/**
 * What whoever installs this app must do in Chancela and in Cloudflare. Shown while a
 * secret is missing or Chancela refuses this app. It names settings, never their values.
 */
function setupGuide(ctx: Ctx, origin: string, refusal: Refusal | null): Response {
  const missing = configProblems(ctx);
  // What to do about each refusal. The sentence before it (REFUSALS) says what was refused.
  const fix: Record<Refusal, string> = {
    CREDENTIAL: `In Chancela, open the app, create a new credential and save it in <code>CHANCELA_API_KEY</code> (steps 2 and 4). Also check that <code>CHANCELA_URL</code> points to the right Chancela.`,
    SITE: `The refused address was <code>${escape(origin)}</code>. In Chancela, open the app and add that address to <b>Sites of this app</b> (step 2). If that is not the address people open in the browser, save the right one in <code>PUBLIC_ORIGIN</code> (step 4).`,
    NO_SITE: `In Chancela, open the app and add <code>${escape(origin)}</code> to <b>Sites of this app</b> (step 2). The rest of the setup is right.`,
  };
  const why = missing.length > 0
    ? `<p class="note">Not set up yet: ${missing.map((name) => `<code>${escape(name)}</code>`).join(" and ")}.</p>`
    : refusal
      ? `<p class="note"><b>Reason:</b> ${escape(REFUSALS[refusal])}</p>\n<p class="note">${fix[refusal]}</p>`
      : "";
  return notice("Set up sign-in with Chancela", `${why}
<p class="note">The users of this app come from Chancela. Whoever administers Chancela does steps 1 to 3; whoever publishes this app does step 4.</p>
<ol class="steps">
<li><b>In Chancela, under Schema</b>, add the prop <code>role</code>, with the values <code>administrator</code>, <code>employee</code> and <code>visitor</code>, and this app's permissions, <code>tasks.readAll</code>, <code>tasks.editAll</code> and <code>tasks.complete</code>, of type <code>boolean</code>. (Only the first time.)</li>
<li><b>Under Apps → Create app</b>, name it “${escape(label.name)}” and copy the credential <code>chk_…</code>, which is shown only once. Then, in the app:
  <ul>
  <li>tick <b>Read</b> on <code>role</code>, <code>tasks.readAll</code>, <code>tasks.editAll</code> and <code>tasks.complete</code>, and only on them (do not tick Write);</li>
  <li>under Extra powers, tick <b>List users</b>;</li>
  <li>under Sites of this app, add <code>${escape(origin)}</code>;</li>
  <li>tick <b>Allow personal API tokens for this app</b>, if anyone will use API mode.</li>
  </ul></li>
<li><b>Under Users</b>, set each person's <code>role</code>. <code>administrator</code> does everything. <code>employee</code> and <code>visitor</code> only do what the ticked permissions give: <code>tasks.readAll</code> sees the board; <code>tasks.complete</code> also completes tasks and can be put in charge of one; <code>tasks.editAll</code> also creates, edits, moves, completes, comments, archives and duplicates. Without any of them, or without a valid <code>role</code>, the person does not get in.</li>
<li><b>In this app's Cloudflare dashboard</b> (Workers &amp; Pages → the Worker → Settings → Variables and Secrets → Add, type Secret), create:
  <ul>
  <li><code>CHANCELA_URL</code>: the address of Chancela, such as <code>https://chancela.example.com</code>;</li>
  <li><code>CHANCELA_API_KEY</code>: the credential <code>chk_…</code> from step 2;</li>
  <li><code>PUBLIC_ORIGIN</code> (optional): the address people open in the browser, such as <code>https://tasks.example.com</code>, only the site, nothing after it. Needed only when that address just forwards to the Worker and the address shown in step 2 comes out different (for example, <code>…workers.dev</code>).</li>
  </ul></li>
</ol>
<p class="note">After saving, reload this page.</p>
<p><a class="btn primary" href="/">Try again</a></p>`, 503, true);
}

const BOARD = document(label.name, "app.js", `<body>
<header class="top">
  ${BRAND}
  <div class="top-right">
    <span id="status" class="status" data-s="loading" aria-live="polite"><i class="dot"></i><span id="status-text">Connecting…</span></span>
    <span class="who" id="me"></span>
    <button class="icon-btn" id="theme" type="button" aria-label="Switch between light and dark theme" title="Theme"></button>
    <a class="btn sm" id="export-all" href="/api/export" download title="Downloads a JSON file with every task on the board, archived ones included">Export</a>
    <button class="btn sm" id="import-all" type="button" title="Adds every task of an exported JSON file to the board" hidden>Import</button>
    <button class="btn ghost sm" id="logout" type="button">Sign out</button>
    <button class="btn primary" id="new-card" type="button" title="Shortcut: N">+ New task</button>
  </div>
</header>
<nav class="nav" aria-label="Views">
  <div class="tabs" role="tablist">
    <button class="tab" role="tab" type="button" data-view="board" aria-selected="true">Board</button>
    <button class="tab" role="tab" type="button" data-view="list" aria-selected="false">List</button>
    <button class="tab" role="tab" type="button" data-view="dashboard" aria-selected="false">Dashboard</button>
    <button class="tab" role="tab" type="button" data-view="users" aria-selected="false" hidden>Users</button>
    <button class="tab" role="tab" type="button" data-view="api" aria-selected="false">API</button>
  </div>
</nav>
<div class="banner" id="banner" hidden></div>
<div id="board-tools">
<section class="tools" aria-label="Filters">
  <input id="search" class="search" type="search" placeholder="Search tasks  ( / )" aria-label="Search tasks" autocomplete="off">
  <div class="chips" id="chips" aria-label="Priority">
    <button class="chip" type="button" data-prio="all" aria-pressed="true">All</button>
    <button class="chip" type="button" data-prio="high" aria-pressed="false">High</button>
    <button class="chip" type="button" data-prio="medium" aria-pressed="false">Medium</button>
    <button class="chip" type="button" data-prio="low" aria-pressed="false">Low</button>
  </div>
  <span class="sep" aria-hidden="true"></span>
  <div class="chips" id="due-chips" aria-label="Due date">
    <button class="chip" type="button" data-due="late" aria-pressed="false">Overdue</button>
    <button class="chip" type="button" data-due="today" aria-pressed="false">Due today</button>
    <button class="chip" type="button" data-due="week" aria-pressed="false">Next 7 days</button>
  </div>
  <select id="owner-filter" class="sel" aria-label="Filter by person in charge"></select>
  <select id="topic-filter" class="sel" aria-label="Filter by topic"></select>
  <select id="tag-filter" class="sel" aria-label="Filter by tag"></select>
  <select id="sort-by" class="sel" aria-label="Sort the tasks on the board">
    <option value="manual">Manual order</option>
    <option value="due">Sort by due date</option>
    <option value="prio">Sort by priority</option>
  </select>
  <button class="btn ghost sm" id="clear-filters" type="button" hidden>Clear filters</button>
</section>
<div class="summary">
  <div class="summary-line" id="stats"></div>
  <div class="bar" aria-hidden="true"><i id="bar"></i></div>
</div>
</div>
<main id="view-board" class="board" aria-label="Task board"></main>
<main id="view-list" hidden></main>
<main id="view-dashboard" hidden></main>
<main id="view-users" hidden></main>
<main id="view-api" hidden></main>
<div id="modals"></div>
<div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
<noscript><p class="muted">This page needs JavaScript.</p></noscript>
</body>`);

const STATE_COOKIE = "tm_login";
const STATE_PARAM = "s";

export function pageRoutes(server: Server, ctx: Ctx): void {
  // The whole sign-in. The browser arrives with this app's cookie, with a one-time code
  // from Chancela, or with nothing; Chancela says who it is or where to send it.
  server.route("GET", "/", async (request) => {
    const url = new URL(request.url);
    // The address in the person's browser, which is what Chancela must know and send them back to.
    const origin = ownOrigin(request, ctx.secrets);
    const secure = origin.startsWith("https:");

    // A code is accepted only in the browser that asked for it: the value in the address
    // must match the cookie set before leaving. Otherwise someone could hand a victim a
    // link that signs them in to the attacker's account.
    const code = url.searchParams.get("chancela_code");
    const state = cookie(request, STATE_COOKIE);
    const ours = code !== null && state !== null && state.length >= 20 && safeEqual(state, url.searchParams.get(STATE_PARAM) ?? "");

    let session: Session | null = null;
    let newState = "";
    try {
      if (ours) {
        const traded = await resolveSession(ctx, code, `${origin}/`);
        if (traded.who && traded.setCookie?.startsWith(`${SESSION_COOKIE}=`)) {
          return redirect("/", [traded.setCookie, clearCookie(STATE_COOKIE, request, ctx)]);
        }
      }
      const token = ours ? null : sessionToken(request);
      if (token) session = await resolveSession(ctx, token, `${origin}/`);
      // Nothing that opens a session: ask for the way to sign in, carrying a new state.
      if (!session?.who) {
        newState = randomToken();
        session = await resolveSession(ctx, null, `${origin}/?${STATE_PARAM}=${newState}`);
      }
    } catch (error) {
      if (!(error instanceof ChancelaError)) throw error;
      if (error.trouble !== "UNAVAILABLE") return setupGuide(ctx, origin, error.refusal);
      return notice("Chancela is down", `<p class="note">Sign-in to this app goes through Chancela, which did not answer just now. Try again in a moment.</p>
<p><a class="btn primary" href="/">Try again</a></p>`, 503);
    }

    if (!session.who) {
      if (!session.next) return setupGuide(ctx, origin, "NO_SITE"); // no site registered for this app in Chancela
      return redirect(session.next, [`${STATE_COOKIE}=${newState}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`]);
    }
    if (url.search) return redirect("/");
    if (!session.who.role || !session.who.can) {
      const why = !session.who.role
        ? `<p class="note"><b>Reason:</b> Chancela did not give this app a valid value of the prop <code>role</code> for your user. The accepted values are <code>administrator</code>, <code>employee</code> and <code>visitor</code>.</p>
<p class="note">Ask a Chancela administrator to check two things: that your user has the prop <code>role</code> with one of those values, and that this app has <b>Read</b> ticked on the prop <code>role</code> (without it, Chancela does not show it to this app).</p>`
        : `<p class="note"><b>Reason:</b> your user is <code>${escape(session.who.role)}</code> and has none of this app's permissions: <code>tasks.readAll</code>, <code>tasks.complete</code> or <code>tasks.editAll</code>.</p>
<p class="note">Ask a Chancela administrator to tick the permission you need on your user, and to check that this app has <b>Read</b> ticked on those permissions (without it, Chancela does not show them to this app).</p>`;
      return notice("No access", `<p class="note">You signed in as <b>${escape(session.who.email)}</b>, but that user has no access to ${escape(label.name)}.</p>
${why}
<p><a class="btn primary" href="/">Try again</a> <a class="btn" href="${escape(chancelaUrl(ctx) ?? "/")}/me">Open Chancela</a></p>`, 403);
    }
    return page(BOARD);
  });

  // After "Sign out". Going straight back to `/` would sign the person in again, because the
  // session at Chancela is still open: only Chancela can end it.
  server.route("GET", "/signed-out", () => {
    const chancela = chancelaUrl(ctx);
    return notice("You signed out", `<p class="note">You signed out of ${escape(label.name)} in this browser.</p>
<p class="note">Your session at Chancela is still open, and it is what opens this app and the organization's other apps. On a shared computer, sign out there too.</p>
<p><a class="btn primary" href="/">Sign in again</a>${chancela ? ` <a class="btn" href="${escape(chancela)}/me">Sign out of Chancela</a>` : ""}</p>`);
  });
}
