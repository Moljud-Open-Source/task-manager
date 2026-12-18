# Setting up Task Manager with Chancela

Task Manager **keeps no users, passwords or sessions**. All of that comes from [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory: a person signs in to Chancela (with their Google account) and is already inside Task Manager. On every request, Task Manager asks Chancela who the person is, so signing out there, being deactivated, changing role or losing a permission takes effect at once.

## What Task Manager reads: `role` and the `tasks.*` permissions

From Chancela, Task Manager reads only the prop `role` and three permissions (flags), and never writes anything there:

| Prop | Type | What it gives here |
|---|---|---|
| `role` | `string`, required | `administrator`, `employee` or `visitor` |
| `tasks.readAll` | `boolean` | See the board (and export it) |
| `tasks.complete` | `boolean` | See the board, **complete** tasks (move them to the last column) and **be put in charge** of one |
| `tasks.editAll` | `boolean` | See the board, create, edit, move, complete, comment, archive and duplicate tasks |

- **`administrator`** does everything, and their permissions are ignored. Only an administrator deletes tasks, creates, edits, reorders and deletes columns, and imports.
- **`employee` and `visitor`** do only what their ticked permissions give. Without any `tasks.*` permission, the person **does not get in**.
- A permission counts only when it is `true`. Unticked, missing, or any other kind of value (such as the text `"true"`) is "no".
- Every permission includes seeing the board. Apart from that, none includes another: `tasks.editAll` does not make anyone someone to put in charge. Whoever edits and should also be put in charge of tasks needs `tasks.editAll` **and** `tasks.complete`.
- A missing `role`, or any other value, does not get in. The front page explains why.
- Permissions of other systems (`finance.*`, `hub.*` and so on) do not count here.
- **Earlier values.** The first installations of Task Manager used Portuguese role values. `administrador`, `funcionario` and `visitante` are still accepted, as `administrator`, `employee` and `visitor`, so a Chancela that already uses them needs no change.

Who can be put in charge of a task: `administrator` and whoever has `tasks.complete`.

Nothing else is read: no name, no department, and not Chancela's own "administrator" flag (being an administrator of Chancela does not make anyone an administrator here). The e-mail identifies the person, and the part before the `@` is shown as their name on the board.

### Who can do what

| Action | `administrator` | `tasks.editAll` | `tasks.complete` | `tasks.readAll` | no `tasks.*` permission |
|---|---|---|---|---|---|
| See the board and the history, export | yes | yes | yes | yes | does not get in |
| Complete a task (move it to the last column) | yes | yes | yes | no | does not get in |
| Be put in charge of a task | yes | no* | yes | no | does not get in |
| Create, edit, move, comment, archive, duplicate, archive completed tasks | yes | yes | no | no | does not get in |
| Delete tasks, manage columns, import | yes | no | no | no | does not get in |

\* Only with `tasks.complete` too.

## Setting it up in Chancela

Whoever administers Chancela does steps 1 to 3. Whoever publishes Task Manager does step 4. While something is missing, Task Manager's front page shows these same steps.

1. **Create the props** (only the first time). In Chancela's panel, under **Schema**, add the key `role` (type `string`, with the allowed values `administrator`, `employee` and `visitor`) and the keys `tasks.readAll`, `tasks.editAll` and `tasks.complete` (type `boolean`). If your organization already keeps its schema as a JSON file, add them there and use **Import JSON**.

2. **Register Task Manager as an app.** Under **Apps → Create app**, name it "Task Manager". The panel shows the credential (`chk_…`) **only once**: copy it and keep it. Then, on the app's page:
   - Under *Permissions per prop*, tick **Read** on `role`, `tasks.readAll`, `tasks.editAll` and `tasks.complete`, and only on them (the permissions of other systems are not read here). Do not tick Write.
   - Under *Extra powers*, tick **List users**. It lets people assign a task to someone who has never opened the board. Without it the app works, but only knows who has already signed in.
   - Under *Sites of this app*, write Task Manager's address, such as `https://tasks.example.com`. Without it, Chancela never sends anyone back here.
   - Tick **Allow personal API tokens for this app**, if anyone will use API mode.

3. **Set each person's `role` and permissions**, under **Users**: `role` is `administrator`, `employee` or `visitor`; for anyone who is not an `administrator`, tick `tasks.readAll`, `tasks.complete` and/or `tasks.editAll` (tables above). Whoever has none does not get in.

4. **Save Task Manager's two secrets**: `CHANCELA_URL` (the address of Chancela) and `CHANCELA_API_KEY` (the credential from step 2). See [Settings](../README.md#settings) for how, wherever the app runs.

   If people open Task Manager through a domain that only **forwards** to the Worker (the app then sees its own address as `…workers.dev`), also save `PUBLIC_ORIGIN`, the same way, with the address shown in the browser, such as `https://tasks.example.com` (only the site, nothing after it). That is the address the app then gives Chancela, and the one that must be in *Sites of this app*. A domain attached to the Worker itself (**Settings → Domains & Routes**) does not need this.

Publish Chancela (a version with personal API tokens) **before** Task Manager.

## Signing in and out

- There is no sign-in page here. Whoever opens the app without being signed in is sent to Chancela and comes back already inside.
- **Sign out** ends access to Task Manager in that browser. The session at Chancela goes on, and it is what opens this and the other apps: on a shared computer, sign out there too.
- To take someone's access away, deactivate them in Chancela. To change what they may do, change their `role` or their `tasks.*` permissions. It takes effect on the next request.

## API mode

To use Task Manager without a browser (a script, an agent), a person creates a **personal API token in Chancela**: in their profile (`/me`), under **API tokens**, picking "Task Manager" in the list of apps. The board's **API** tab has a shortcut.

- The token starts with `cht_`, is shown only once and is valid for 1 to 365 days (90 by default). Each person can have up to 10 per app.
- It is sent with every call, in the header `Authorization: Bearer <token>`, and does what its owner may do: an `administrator`'s token does everything, and the others do what their owner's `tasks.*` permissions give.
- The routes are the ones the screen uses. The main ones: `GET /api/board`, `POST /api/cards`, `PATCH /api/cards/:id`, `POST /api/cards/:id/comments`, `POST /api/cards/:id/archive`, `GET /api/export`, `POST /api/import`.
- It stops working when it expires, when its owner revokes it in Chancela, when its owner is deactivated, or when an administrator unticks "Allow personal API tokens for this app" on the app.

```bash
curl -H "Authorization: Bearer YOUR_TOKEN" https://YOUR-APP/api/board
```

A task has these fields: `title` (required, up to 140 characters), `desc` (up to 2000), `col` (a column id; without it, the first column), `prio` (`high`, `medium` or `low`), `due` (`YYYY-MM-DD`, or `""` for none), `topic` (up to 30), `tag` (up to 24), `ownerIds` (up to 10 e-mails of active people) and `checklist` (up to 50 items `{ "text", "done" }`). Send `version` with a `PATCH`: if someone else saved first, the answer is `409 VERSION_CONFLICT` with the current task. The names of the first versions, `tema` for `topic` and `alta`, `media`, `baixa` for the priorities, are still accepted.

## Coming from the version with its own users

When this version is published over a database that already has data:

- Tasks, columns, comments and histories stay. Where a person's id was, there is now the **e-mail** they had here. For their tasks to keep the same owner, the person must exist in Chancela **with the same e-mail**.
- Accounts, passwords, invite links, sessions, `mjc_` tokens, the `/setup` page and the roots are gone, and their data is deleted. **There is no way back** other than restoring a backup of the database.
- Whoever was on the board shows as "No access" until Chancela confirms them (active, and `administrator` or with `tasks.complete`).
- The secret `SETUP_ROOT_PASSWORD_SHA256` can be removed.

When the English version is published over a database of a Portuguese one, the priorities and the field `tema` are converted, and the four default columns get English names, as long as they still have their original names. History entries written before stay as they were.

## Decisions and limits

- **If Chancela is down, nobody gets in.** The app asks it on every request and does not keep an old answer.
- The list of people on the board is copied from Chancela at most once a minute. So someone deactivated may still show as an option for a task for up to a minute. That gives nobody access: access is always checked at the time.
- Whoever loses access stays on the tasks they were in charge of, marked "No access", but cannot be added to new ones.
- The app reads up to 2,000 users from Chancela.
- The last column of the board counts as "done". A new column goes before it.
- The audit log of the old `/setup` page stays stored in the database, with no screen. The record of who signed in and who created tokens is now Chancela's audit log.

## Export and import

At the top of the screen, on any tab, **Export** downloads a file with every task on the board (archived ones included), the columns and the comments. Anyone who sees the board can export it.

**Import** (administrators only), next to it, reads such a file and **adds** its tasks as new ones: nothing that already exists is changed or deleted, so importing the same file twice duplicates the tasks. Each task goes to the column with the same name (or to the first one, if there is none). A person in charge who has no access to the board is left out. The automatic history is not carried over; the comments are, with the name of who wrote them and the mark "(imported)". Limit per file: 1,000 tasks.

## Where everything is

`sandbox/main.ts` registers the routes. `chancela.ts` is the only file that talks to Chancela. `auth.ts` finds out who makes each request (cookie or API token). `board.ts` is the board and the copy of who can be put in charge. `pages.ts` serves the pages, and `/` is also the way in. `label.ts` reads the brand from `public/label/`. `public/assets/` holds the scripts and the layout.
