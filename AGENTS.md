# Task Manager

This project is built with Redoma. Its rules for agents are in `redoma/AGENTS.md`: read and follow them before doing anything. The rules below are Task Manager's and come on top of them.

## What it is

A task board whose people come from Chancela (`sandbox/chancela.ts` is the only file that talks to it). How it is set up, who may do what and the API are in `docs/setup.md`: keep that file in step when a rule changes.

## The brand

`sandbox/public/label/` (`label.json`, `theme.css`, `logo.svg`, `logo-dark.svg`, `favicon.svg`) is the brand. In this repository it holds Moljud's brand, which is not under the MIT license (`LICENSE-BRAND.md`): never copy it into code, docs or anything outside that folder. Change the name, colors or logos there, never in code. `sandbox/label.ts` reads `label.json`; `sandbox/public/assets/app.css` holds only the layout and uses the variables of `theme.css`.

## Compatibility with the first installations

The app was first written in Portuguese and is in use. Keep these working unless the user asks otherwise:

- the role values `administrador`, `funcionario` and `visitante`, accepted as `administrator`, `employee` and `visitor` (`sandbox/chancela.ts`);
- the task field `tema` (now `topic`) and the priorities `alta`, `media` and `baixa` (now `high`, `medium`, `low`) in the API and in imported files (`sandbox/board.ts`);
- the migrations in `sandbox/db.ts`: append new ones, never edit one that exists.

## Language

Everything is in English: screens, messages, comments, docs and commit messages. `LICENSE-BRAND.md` is the only file that is also in Portuguese.
