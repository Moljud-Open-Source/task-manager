# Moljud Control (task-manager)

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything.

This file is the project's.

## The brand lives in `sandbox/public/label/`

- `label.json`, `theme.css`, `logo.svg`, `logo-dark.svg` and `favicon.svg` are the brand. Code reads them through `sandbox/label.ts`; never write a brand name, color or logo anywhere else in the app.
- In this repository the folder holds Moljud's brand, which is not under the MIT license (`LICENSE-BRAND.md`): never copy it into code, docs or anything outside that folder.
- Organizations copy this project and put their brand in that folder. An update only adds files missing there; it never overwrites one.
- Tests must pass with any brand: read the name from `LABEL` instead of writing it.

## Project notes

`sandbox/LEIAME.md` is the guide for people; `sandbox/main.ts` starts the app.

- **Users and API tokens live in Chancela, never here.** Every request is checked there (`sandbox/chancela.ts` is the only file that talks to it).
- **Permissions** follow the [Moljud Auth Standard](https://github.com/Moljud-Open-Source/Moljud-Auth-Specs): an administrator or the root of Chancela and `writeAll` do everything, `readAll` only reads, nothing else exists. Only the boolean `true` grants. The app sends its own schema (`SCHEMA` in `sandbox/chancela.ts`). Do not add a `role`, a prefixed flag or an operation only for administrators.
- **One change lives outside `sandbox/`**: `global_fetch_strictly_public` in `redoma/tools/config.ts`, needed to call Chancela when it is a Worker on the same account. `node sync/redoma.ts` removes it; put it back. (`node sync/task-manager.ts` does not: it brings this repository's engine, change included.)
- Updates are the scripts in `sync/`, and each one lists everything it writes: `node sync/task-manager.ts` brings a new version of this project to a copy of it, `node sync/redoma.ts` the newest Redoma engine. Never run them: they are the user's call.
- The database keeps its name (`app`) and `package.json` its `name`: a new one publishes a new, empty app.
- User-facing text is in Portuguese; code and comments are in English.
