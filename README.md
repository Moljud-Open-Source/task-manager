# Task Manager

A task board for a team: a kanban **Board**, a sortable **List** and a **Dashboard** with what is open, overdue and due soon. Tasks have priorities, due dates, topics, tags, several people in charge, a checklist, comments and a history of every change. The whole board can be exported to a JSON file and imported back.

Task Manager keeps **no users of its own**. People sign in at [Chancela](https://github.com/Moljud-Open-Source/Chancela), the organization's user directory, and come back already inside. Props in Chancela decide what each person may do here: a `role` (`administrator`, `employee` or `visitor`) and three permissions, `tasks.readAll`, `tasks.complete` and `tasks.editAll`. Deactivating someone or changing their permissions in Chancela takes effect on their next click.

It runs on Cloudflare Workers (the free plan is enough) or on a Linux server, and it is built on [Redoma](https://github.com/Moljud-Open-Source/Redoma).

## Documentation

| You want to | Read |
|---|---|
| Publish Task Manager | [Setup](#setup), below |
| Configure Chancela, understand who can do what, use the API | [docs/setup.md](docs/setup.md) |
| Change the logo, colors or name | [Your brand](#your-brand), below |
| Run commands, publish from a terminal, run on Linux | [redoma/README.md](redoma/README.md), the manual of the engine |

## Setup

You need a Chancela installation first: see [its README](https://github.com/Moljud-Open-Source/Chancela#setup).

1. **Create your repository.** On [Task Manager's page on GitHub](https://github.com/Moljud-Open-Source/task-manager), press **Fork**, or **Use this template** → **Create a new repository** for a private copy.

2. **Name the project.** A fresh copy is still named `redoma`, and that name becomes the name of the Worker. On a computer with [Node.js](https://nodejs.org) 22.18 or newer, in your repository's folder:

   ```bash
   npm install
   ```

   ```bash
   npm run rename task-manager
   ```

   Commit and push the result. Do it before the first publication: renaming a published app later creates a new, empty one.

3. **Create the Worker.** In the [Cloudflare dashboard](https://dash.cloudflare.com): **Workers & Pages** → **Create application** → **GitHub** → pick your repository. For the project name, use the `name` written in `wrangler.jsonc`. Leave the build command empty, keep the deploy command it suggests, and press **Save and Deploy**. The page shows your address.

4. **Register the app in Chancela** and set the people's permissions: steps 1 to 3 of [docs/setup.md](docs/setup.md#setting-it-up-in-chancela).

5. **Set the settings** below, then open your address. While one is missing or wrong, the front page says which one, by name, and repeats these steps.

From then on, every push to the main branch publishes the new version. The settings stay.

## Settings

Task Manager needs two settings, both of type secret:

| Name | Required | What it is for |
|---|---|---|
| `CHANCELA_URL` | Yes | The address of Chancela, such as `https://chancela.example.com` |
| `CHANCELA_API_KEY` | Yes | This app's credential in Chancela. It starts with `chk_` and is shown only once, when an administrator creates the app there |
| `PUBLIC_ORIGIN` | No | The address people open, such as `https://tasks.example.com`, only when it just forwards to the Worker (see [docs/setup.md](docs/setup.md#setting-it-up-in-chancela)) |

Save them wherever the app runs:

| Where the app runs | How |
|---|---|
| Cloudflare, published through Git | In the dashboard: **Workers & Pages** → the Worker → **Settings** → **Variables and Secrets** → **Add** → type **Secret** → name and value → **Deploy** |
| Your computer (`npm run dev`) | `npm run secret set CHANCELA_URL` and `npm run secret set CHANCELA_API_KEY` |
| Cloudflare, published from a terminal | The same commands also send them to Cloudflare when the terminal is logged in. They tell you. |
| A Linux server | The same commands, on the server itself |

The command asks for the value at a hidden prompt. Never put the credential in a file of the repository, or in a chat. The database and everything else are created by themselves, and `REDOMA_NAME`, which shows in `wrangler.jsonc`, is generated.

## On your computer

```bash
npm install
```

```bash
npm run test
```

```bash
npm run dev
```

`npm run dev` needs the settings on your machine too (see above), and `http://localhost:3000` among the *Sites of this app* in Chancela. Publishing from a terminal and running as a Linux service are in [redoma/README.md](redoma/README.md).

## Your brand

The brand lives in `sandbox/public/label/`, and no code needs to change to replace it:

- `label.json`: the app's name (page titles, the header, e-mail reminders) and the paths of the files below.
- `theme.css`: the colors, for the light and the dark theme, and the fonts.
- `logo.svg` (for light backgrounds), `logo-dark.svg` (for dark backgrounds) and `favicon.svg`.

It comes with Moljud's brand, which is not open source: to redistribute Task Manager as your own product, replace all of it (see [License](#license)).

## Updating the engine

`npm run update` replaces `redoma/` and `deps/` with the newest [Redoma](https://github.com/Moljud-Open-Source/Redoma), lists what changes, asks you to confirm and checks that the app still passes. It never touches `sandbox/`. Commit everything before you run it.

## License

The code is open source, under the [MIT license](LICENSE).

The brand in `sandbox/public/label/` (name, logo, icon, colors and visual style) belongs to Moljud and is not under the MIT license: see [LICENSE-BRAND.md](LICENSE-BRAND.md). To redistribute Task Manager as your own product, proprietary or white-label, replace everything in that folder with your own brand.
