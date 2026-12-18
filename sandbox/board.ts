import type { SqlParam } from "../deps/databases.ts";
import type { Server } from "../deps/server.ts";
import type { User } from "./auth.ts";
import { nameOf, signedIn, troubleResponse } from "./auth.ts";
import { chancelaUrl, listPeople } from "./chancela.ts";
import type { Ctx, Fields } from "./http.ts";
import { fail, json, readBody } from "./http.ts";
import { randomId } from "./ids.ts";

// The task board. The last column is "done". Everyone who gets in sees it and exports it.
// What else a person may do comes from `role` and the flags of this app in Chancela
// (see `canOf` in chancela.ts):
// - `tasks.editAll`: create, edit, move, complete, comment, archive and duplicate tasks;
// - `tasks.complete`: complete a task (move it to the last column), and be put in charge of one;
// - `administrador`: all that, and also delete tasks, manage the columns and import.
//
// People are identified by e-mail and come from Chancela. The table `people` is a copy
// kept only to list who can be put in charge of a task (`administrador` or `tasks.complete`):
// its `role` is "admin" for an administrador and "basic" for the others.

type Statement = [string, ...SqlParam[]];
type Column = { id: string; name: string; wip: number; pos: number };
type Item = { id: string; text: string; done: boolean };
type CardRow = {
  id: string; title: string; descr: string; col: string; pos: number; prio: string; due: string; tema: string; tag: string;
  owner_id: string | null; owners: string; checklist: string; archived: number; done_at: number; version: number; created_at: number; updated_at: number; comments?: number;
};
type PersonRow = { email: string; role: string; active: number };

/** A person as the screen expects: `status` is "active" or, for someone who lost access, "disabled". */
function personJson(p: PersonRow) {
  return { id: p.email, username: nameOf(p.email), email: p.email, role: p.role, status: p.active === 1 ? "active" : "disabled" };
}

const SYNC_EVERY = 60_000; // the copy of who may use the board is refreshed at most once a minute
type CardInput = { title?: string; desc?: string; col?: string; pos?: number; prio?: string; due?: string; tema?: string; tag?: string; ownerIds?: string[]; checklist?: Item[] };

const PRIOS: Record<string, string> = { alta: "Alta", media: "Média", baixa: "Baixa" };
const MAX_OWNERS = 10;
const EXPORT_APP = "moljud-control";
const MAX_IMPORT_CARDS = 1000;
const MAX_IMPORT_CHARS = 5_000_000;

function cardJson(c: CardRow) {
  return {
    id: c.id, title: c.title, desc: c.descr, col: c.col, pos: c.pos, prio: c.prio, due: c.due, tema: c.tema, tag: c.tag,
    ownerId: c.owner_id, ownerIds: JSON.parse(c.owners) as string[], checklist: JSON.parse(c.checklist) as Item[], archived: c.archived === 1, doneAt: c.done_at,
    version: c.version, createdAt: c.created_at, updatedAt: c.updated_at, comments: c.comments ?? 0,
  };
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim().length <= max ? value.trim() : null;
}

/** Reads the task fields present in `body`. Absent fields stay absent. */
function readCard(body: Record<string, unknown> | null): CardInput | { fields: Fields } {
  if (body === null) return { fields: { body: "Envie um objeto JSON." } };
  const fields: Fields = {};
  const out: CardInput = {};
  if (body.title !== undefined) {
    const title = text(body.title, 140);
    if (!title) fields.title = "Dê um título à tarefa (até 140 caracteres).";
    else out.title = title;
  }
  const short: [keyof CardInput & ("desc" | "tema" | "tag"), number][] = [["desc", 2000], ["tema", 30], ["tag", 24]];
  for (const [key, max] of short) {
    if (body[key] === undefined) continue;
    const value = text(body[key], max);
    if (value === null) fields[key] = `Use até ${max} caracteres.`;
    else out[key] = value;
  }
  if (body.col !== undefined) {
    if (typeof body.col !== "string") fields.col = "Coluna inválida.";
    else out.col = body.col;
  }
  if (body.pos !== undefined) {
    if (typeof body.pos !== "number" || !Number.isFinite(body.pos)) fields.pos = "Posição inválida.";
    else out.pos = body.pos;
  }
  if (body.prio !== undefined) {
    if (typeof body.prio !== "string" || !(body.prio in PRIOS)) fields.prio = "Prioridade inválida.";
    else out.prio = body.prio;
  }
  if (body.due !== undefined) {
    const due = body.due;
    if (typeof due !== "string" || (due !== "" && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due))))) fields.due = "Prazo inválido.";
    else out.due = due;
  }
  // `ownerIds` is the list of people in charge. The older `ownerId` (one person or null) still works.
  if (body.ownerIds !== undefined) {
    const ids = body.ownerIds;
    if (!Array.isArray(ids) || ids.length > MAX_OWNERS || ids.some((id) => typeof id !== "string")) fields.ownerIds = `Escolha até ${MAX_OWNERS} responsáveis.`;
    else out.ownerIds = [...new Set(ids as string[])];
  } else if (body.ownerId !== undefined) {
    if (body.ownerId !== null && typeof body.ownerId !== "string") fields.ownerId = "Responsável inválido.";
    else out.ownerIds = body.ownerId ? [body.ownerId] : [];
  }
  if (body.checklist !== undefined) {
    const list = body.checklist;
    const items: Item[] = [];
    if (!Array.isArray(list) || list.length > 50) fields.checklist = "O checklist aceita até 50 itens.";
    else {
      for (const raw of list as Record<string, unknown>[]) {
        const itemText = text(raw?.text, 140);
        if (!itemText) {
          fields.checklist = "Cada item precisa de um texto de até 140 caracteres.";
          break;
        }
        items.push({ id: typeof raw.id === "string" && raw.id.length <= 40 ? raw.id : randomId("i"), text: itemText, done: raw.done === true });
      }
      out.checklist = items;
    }
  }
  return Object.keys(fields).length > 0 ? { fields } : out;
}

function brDate(due: string): string {
  return due.split("-").reverse().join("/");
}

const invalid = (fields: Fields) => fail(422, "VALIDATION_ERROR", "Dados inválidos.", fields);
const noCard = () => fail(404, "CARD_NOT_FOUND", "Tarefa não encontrada. Ela pode ter sido excluída.");
const noColumn = () => fail(404, "COLUMN_NOT_FOUND", "Coluna não encontrada.");
const onlyComplete = () => fail(403, "FORBIDDEN", "O seu perfil só pode concluir tarefas: movê-las para a última coluna.");
const onlyView = () => fail(403, "FORBIDDEN", "O seu perfil só pode visualizar o quadro.");
const personRole = (me: User) => (me.can.admin ? "admin" : "basic");

export function boardRoutes(server: Server, ctx: Ctx): void {
  const { db } = ctx;
  const user = (handler: Parameters<typeof signedIn>[1]) => signedIn(ctx, handler);
  const editor = (handler: Parameters<typeof signedIn>[1]) => signedIn(ctx, handler, "edit");
  const admin = (handler: Parameters<typeof signedIn>[1]) => signedIn(ctx, handler, "admin");

  /**
   * Copies from Chancela who may use the board now. Everyone else already in the copy
   * becomes inactive, and stays listed for the tasks they are in. Returns false when
   * Chancela did not give this app the power "list users": the copy then holds only the
   * people who have opened the board.
   */
  async function syncPeople(force = false): Promise<boolean> {
    const now = Date.now();
    const [last] = await db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'people_synced'");
    const state = last ? (JSON.parse(last.value) as { at: number; listed: boolean }) : null;
    if (state && !force && now - state.at < SYNC_EVERY) return state.listed;
    const listed = await listPeople(ctx);
    const mark: Statement = ["INSERT INTO meta (key, value) VALUES ('people_synced', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", JSON.stringify({ at: now, listed: listed !== null })];
    if (listed === null) {
      await db.query(...mark);
      return false;
    }
    await db.batch([
      ["UPDATE people SET active = 0"],
      ...listed.map((p): Statement => ["INSERT INTO people (email, role, active) VALUES (?, ?, 1) ON CONFLICT (email) DO UPDATE SET role = excluded.role, active = 1", p.email, p.admin ? "admin" : "basic"]),
      mark,
    ]);
    return true;
  }

  /** The e-mails among `emails` that are not active people, after a fresh look at Chancela if needed. */
  async function notActive(emails: string[]): Promise<string[]> {
    if (emails.length === 0) return [];
    const missing = async () => {
      const found = await db.query<{ email: string }>(`SELECT email FROM people WHERE active = 1 AND email IN (${emails.map(() => "?").join(", ")})`, ...emails);
      return emails.filter((email) => !found.some((p) => p.email === email));
    };
    const before = await missing();
    if (before.length === 0) return before;
    await syncPeople(true);
    return missing();
  }

  const columns = () => db.query<Column>("SELECT * FROM columns ORDER BY pos, id");
  const log = (cardId: string, by: User, kind: "a" | "c", msg: string): Statement =>
    ["INSERT INTO card_log (card_id, at, by, kind, msg) VALUES (?, ?, ?, ?, ?)", cardId, Date.now(), by.id, kind, msg];
  const card = async (id: string) =>
    (await db.query<CardRow>("SELECT c.*, (SELECT COUNT(*) FROM card_log l WHERE l.card_id = c.id AND l.kind = 'c') AS comments FROM cards c WHERE c.id = ?", id))[0];
  /** After the columns change: a task is done exactly when it sits in the last column. */
  const syncDone = (lastId: string): Statement =>
    ["UPDATE cards SET done_at = CASE WHEN col = ? THEN (CASE WHEN done_at > 0 THEN done_at ELSE ? END) ELSE 0 END WHERE (col = ?) <> (done_at > 0)", lastId, Date.now(), lastId];

  server.route("GET", "/api/board", user(async (_request, me) => {
    let listed: boolean;
    try {
      listed = await syncPeople();
    } catch (error) {
      return troubleResponse(error);
    }
    // Whoever is here and may be put in charge is active, whatever the copy says.
    const [, cols, cards, people] = await db.batch([
      !me.can.assignable
        ? ["UPDATE people SET active = 0 WHERE email = ?", me.id]
        : ["INSERT INTO people (email, role, active) VALUES (?, ?, 1) ON CONFLICT (email) DO UPDATE SET role = excluded.role, active = 1", me.id, personRole(me)],
      ["SELECT * FROM columns ORDER BY pos, id"],
      ["SELECT c.*, (SELECT COUNT(*) FROM card_log l WHERE l.card_id = c.id AND l.kind = 'c') AS comments FROM cards c"],
      ["SELECT email, role, active FROM people ORDER BY email"],
    ]);
    return json({
      me,
      // Where people and their API tokens are managed, and whether Chancela lets this app list its users.
      chancela: { url: chancelaUrl(ctx), listed },
      columns: (cols as unknown as Column[]).map(({ id, name, wip }) => ({ id, name, wip })),
      cards: (cards as unknown as CardRow[]).map(cardJson),
      people: (people as unknown as PersonRow[]).map(personJson),
    });
  }));

  server.route("POST", "/api/cards", editor(async (request, me) => {
    const input = readCard(await readBody(request));
    if ("fields" in input) return invalid(input.fields);
    if (!input.title) return invalid({ title: "Dê um título à tarefa." });
    const cols = await columns();
    const col = cols.find((c) => c.id === input.col) ?? cols[0];
    const owners = (input.ownerIds ?? []).map((email) => email.toLowerCase());
    try {
      if ((await notActive(owners)).length > 0) return invalid({ ownerIds: "Escolha só usuários ativos." });
    } catch (error) {
      return troubleResponse(error);
    }
    const id = randomId("c");
    const now = Date.now();
    await db.batch([
      [`INSERT INTO cards (id, title, descr, col, pos, prio, due, tema, tag, owner_id, owners, checklist, done_at, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(pos), 0) + 1000 FROM cards WHERE col = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, input.title, input.desc ?? "", col.id, col.id, input.prio ?? "media", input.due ?? "", input.tema ?? "", input.tag ?? "",
        owners[0] ?? null, JSON.stringify(owners), JSON.stringify(input.checklist ?? []), col.id === cols.at(-1)!.id ? now : 0, me.id, now, now],
      log(id, me, "a", "criou a tarefa"),
    ]);
    return json({ card: cardJson(await card(id)) }, 201);
  }));

  // Edits and moves. With `version`, the change is refused if someone else saved first.
  server.route("PATCH", "/api/cards/:id", user(async (request, me, { id }) => {
    if (!me.can.edit && !me.can.complete) return onlyView();
    const body = await readBody(request);
    const input = readCard(body);
    if ("fields" in input) return invalid(input.fields);
    const [before, cols] = await Promise.all([card(id), columns()]);
    // Who may only complete sends one change only: the task goes to the last column.
    if (!me.can.edit && (input.col !== cols.at(-1)!.id || Object.keys(input).some((key) => key !== "col"))) return onlyComplete();
    if (!before) return noCard();
    if (typeof body?.version === "number" && body.version !== before.version) {
      return json({ error: { code: "VERSION_CONFLICT", message: "Outra pessoa alterou esta tarefa enquanto você editava." }, card: cardJson(before) }, 409);
    }
    const colName = (colId: string) => cols.find((c) => c.id === colId)?.name ?? "?";
    const changes: string[] = [];
    const next = { ...before };

    if (input.title !== undefined && input.title !== before.title) {
      next.title = input.title;
      changes.push(`renomeou para "${input.title}"`);
    }
    if (input.col !== undefined && input.col !== before.col) {
      if (!cols.some((c) => c.id === input.col)) return invalid({ col: "Essa coluna não existe mais." });
      next.col = input.col;
      changes.push(`moveu para "${colName(input.col)}"`);
    }
    if (input.prio !== undefined && input.prio !== before.prio) {
      next.prio = input.prio;
      changes.push(`mudou a prioridade para ${PRIOS[input.prio]}`);
    }
    const ownerIds = input.ownerIds?.map((email) => email.toLowerCase());
    if (ownerIds !== undefined && JSON.stringify(ownerIds) !== before.owners) {
      const had = JSON.parse(before.owners) as string[];
      // Someone already in charge may stay even without access; anyone added must be active.
      try {
        if ((await notActive(ownerIds.filter((oid) => !had.includes(oid)))).length > 0) return invalid({ ownerIds: "Escolha só usuários ativos." });
      } catch (error) {
        return troubleResponse(error);
      }
      next.owners = JSON.stringify(ownerIds);
      next.owner_id = ownerIds[0] ?? null;
      const names = ownerIds.map(nameOf);
      changes.push(names.length === 0 ? "removeu os responsáveis" : `definiu ${names.length === 1 ? "o responsável" : "os responsáveis"}: ${names.join(", ")}`);
    }
    if (input.due !== undefined && input.due !== before.due) {
      next.due = input.due;
      changes.push(input.due ? `definiu o prazo para ${brDate(input.due)}` : "removeu o prazo");
    }
    if (input.tema !== undefined && input.tema !== before.tema) {
      next.tema = input.tema;
      changes.push(input.tema ? `definiu o tema ${input.tema}` : "removeu o tema");
    }
    if (input.tag !== undefined && input.tag !== before.tag) {
      next.tag = input.tag;
      changes.push(input.tag ? `definiu a etiqueta ${input.tag}` : "removeu a etiqueta");
    }
    if (input.desc !== undefined && input.desc !== before.descr) {
      next.descr = input.desc;
      changes.push("editou a descrição");
    }
    if (input.checklist !== undefined && JSON.stringify(input.checklist) !== before.checklist) {
      next.checklist = JSON.stringify(input.checklist);
      changes.push(`atualizou o checklist (${input.checklist.filter((i) => i.done).length}/${input.checklist.length})`);
    }
    const moved = input.pos !== undefined && input.pos !== before.pos;
    if (changes.length === 0 && !moved) return json({ card: cardJson(before) });

    const lastId = cols.at(-1)!.id;
    if (next.col !== lastId) next.done_at = 0;
    else if (before.done_at === 0) next.done_at = Date.now();
    const statements: Statement[] = [
      [`UPDATE cards SET title = ?, descr = ?, col = ?, prio = ?, due = ?, tema = ?, tag = ?, owner_id = ?, owners = ?, checklist = ?, done_at = ?,
          pos = COALESCE(?, CASE WHEN col = ? THEN pos ELSE (SELECT COALESCE(MAX(pos), 0) + 1000 FROM cards WHERE col = ?) END),
          version = version + 1, updated_at = ?
        WHERE id = ? AND version = ? RETURNING id`,
        next.title, next.descr, next.col, next.prio, next.due, next.tema, next.tag, next.owner_id, next.owners, next.checklist, next.done_at,
        input.pos ?? null, next.col, next.col, Date.now(), id, before.version],
    ];
    if (changes.length > 0) {
      statements.push(["INSERT INTO card_log (card_id, at, by, kind, msg) SELECT ?, ?, ?, 'a', ? WHERE EXISTS (SELECT 1 FROM cards WHERE id = ? AND version = ?)",
        id, Date.now(), me.id, changes.join("; "), id, before.version + 1]);
    }
    const [updated] = await db.batch(statements);
    const after = await card(id);
    if (!after) return noCard();
    if (updated.length === 0) {
      return json({ error: { code: "VERSION_CONFLICT", message: "Outra pessoa alterou esta tarefa ao mesmo tempo. Tente de novo." }, card: cardJson(after) }, 409);
    }
    return json({ card: cardJson(after) });
  }));

  server.route("GET", "/api/cards/:id/log", user(async (_request, _me, { id }) => {
    // `by` is an e-mail. `by_name` is the name kept for someone deleted before the users came from Chancela.
    const rows = await db.query<{ at: number; kind: string; msg: string; by: string | null; by_name: string | null }>(
      "SELECT at, kind, msg, by, by_name FROM card_log WHERE card_id = ? ORDER BY seq DESC LIMIT 200", id);
    return json({ log: rows.map((r) => ({ t: r.at, k: r.kind, m: r.msg, by: r.by_name ?? (r.by ? nameOf(r.by) : null) })) });
  }));

  // Comments are saved on their own, so they never overwrite an edit and are never lost to one.
  server.route("POST", "/api/cards/:id/comments", editor(async (request, me, { id }) => {
    const comment = text((await readBody(request))?.text, 1000);
    if (!comment) return invalid({ text: "Escreva um comentário de até 1000 caracteres." });
    const [added] = await db.batch([
      ["INSERT INTO card_log (card_id, at, by, kind, msg) SELECT ?, ?, ?, 'c', ? WHERE EXISTS (SELECT 1 FROM cards WHERE id = ?) RETURNING seq", id, Date.now(), me.id, comment, id],
      ["UPDATE cards SET updated_at = ? WHERE id = ?", Date.now(), id],
    ]);
    return added.length === 0 ? noCard() : json({ card: cardJson(await card(id)) }, 201);
  }));

  server.route("POST", "/api/cards/:id/archive", editor(async (request, me, { id }) => {
    const archived = (await readBody(request))?.archived !== false;
    await db.batch([
      ["INSERT INTO card_log (card_id, at, by, kind, msg) SELECT ?, ?, ?, 'a', ? WHERE EXISTS (SELECT 1 FROM cards WHERE id = ? AND archived <> ?)",
        id, Date.now(), me.id, archived ? "arquivou" : "desarquivou", id, archived],
      ["UPDATE cards SET archived = ?, version = version + 1, updated_at = ? WHERE id = ? AND archived <> ?", archived, Date.now(), id, archived],
    ]);
    const after = await card(id);
    return after ? json({ card: cardJson(after) }) : noCard();
  }));

  server.route("POST", "/api/cards/:id/duplicate", editor(async (_request, me, { id }) => {
    const source = await card(id);
    if (!source) return noCard();
    const cols = await columns();
    const col = cols.find((c) => c.id === source.col) ?? cols[0];
    const copy = randomId("c");
    const now = Date.now();
    const checklist = (JSON.parse(source.checklist) as Item[]).map((i) => ({ id: randomId("i"), text: i.text, done: false }));
    await db.batch([
      [`INSERT INTO cards (id, title, descr, col, pos, prio, due, tema, tag, owner_id, owners, checklist, done_at, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(pos), 0) + 1000 FROM cards WHERE col = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        copy, `${source.title} (cópia)`.slice(0, 140), source.descr, col.id, col.id, source.prio, source.due, source.tema, source.tag,
        source.owner_id, source.owners, JSON.stringify(checklist), col.id === cols.at(-1)!.id ? now : 0, me.id, now, now],
      log(copy, me, "a", "criou a tarefa (cópia)"),
    ]);
    return json({ card: cardJson(await card(copy)) }, 201);
  }));

  server.route("DELETE", "/api/cards/:id", admin(async (_request, me, { id }) => {
    const [, removed] = await db.batch([
      ["INSERT INTO card_log (card_id, at, by, kind, msg) SELECT id, ?, ?, 'a', 'excluiu a tarefa \"' || title || '\"' FROM cards WHERE id = ?", Date.now(), me.id, id],
      ["DELETE FROM cards WHERE id = ? RETURNING id", id],
    ]);
    if (removed.length === 0) return noCard();
    console.log(`[board] ${me.username} deleted task ${id}`);
    return json({ ok: true });
  }));

  function readColumn(body: Record<string, unknown> | null): { name: string; wip: number } | { fields: Fields } {
    const name = text(body?.name, 40);
    if (!name) return { fields: { name: "Dê um nome à coluna (até 40 caracteres)." } };
    const wip = Number(body?.wip ?? 0);
    return { name, wip: Number.isFinite(wip) ? Math.max(0, Math.min(99, Math.trunc(wip))) : 0 };
  }

  // A new column goes before the last one, so "done" never changes by surprise.
  server.route("POST", "/api/columns", admin(async (request) => {
    const input = readColumn(await readBody(request));
    if ("fields" in input) return invalid(input.fields);
    const cols = await columns();
    const last = cols.at(-1)!, previous = cols.at(-2);
    const id = randomId("k");
    await db.query("INSERT INTO columns (id, name, wip, pos) VALUES (?, ?, ?, ?)", id, input.name, input.wip, previous ? (previous.pos + last.pos) / 2 : last.pos - 1000);
    return json({ column: { id, name: input.name, wip: input.wip } }, 201);
  }));

  server.route("PATCH", "/api/columns/:id", admin(async (request, _me, { id }) => {
    const input = readColumn(await readBody(request));
    if ("fields" in input) return invalid(input.fields);
    const changed = await db.query("UPDATE columns SET name = ?, wip = ? WHERE id = ? RETURNING id", input.name, input.wip, id);
    return changed.length === 0 ? noColumn() : json({ column: { id, ...input } });
  }));

  server.route("POST", "/api/columns/:id/move", admin(async (request, _me, { id }) => {
    const direction = (await readBody(request))?.direction === -1 ? -1 : 1;
    const cols = await columns();
    const index = cols.findIndex((c) => c.id === id);
    if (index < 0) return noColumn();
    const other = cols[index + direction];
    if (!other) return json({ ok: true });
    const order = cols.map((c) => c.id);
    [order[index], order[index + direction]] = [order[index + direction], order[index]];
    await db.batch([
      ...order.map((colId, i): Statement => ["UPDATE columns SET pos = ? WHERE id = ?", (i + 1) * 1000, colId]),
      syncDone(order.at(-1)!),
    ]);
    return json({ ok: true });
  }));

  server.route("DELETE", "/api/columns/:id", admin(async (_request, _me, { id }) => {
    const cols = await columns();
    if (!cols.some((c) => c.id === id)) return noColumn();
    if (cols.length === 1) return fail(409, "LAST_COLUMN", "O quadro precisa de pelo menos uma coluna.");
    const lastAfter = cols.filter((c) => c.id !== id).at(-1)!.id;
    const [removed] = await db.batch([
      ["DELETE FROM columns WHERE id = ? AND NOT EXISTS (SELECT 1 FROM cards WHERE col = ?) RETURNING id", id, id],
      syncDone(lastAfter),
    ]);
    if (removed.length === 0) return fail(409, "COLUMN_NOT_EMPTY", "Mova ou exclua as tarefas desta coluna (inclusive as arquivadas) antes de excluí-la.");
    return json({ ok: true });
  }));

  // Export and import. The file is the whole board as JSON: columns, tasks (archived ones
  // too) and their comments. Importing only adds tasks: it never changes or deletes one.
  server.route("GET", "/api/export", user(async () => {
    const [cols, cards, comments] = await db.batch([
      ["SELECT * FROM columns ORDER BY pos, id"],
      ["SELECT * FROM cards ORDER BY pos, id"],
      ["SELECT card_id, at, by, by_name, msg FROM card_log WHERE kind = 'c' ORDER BY seq"],
    ]);
    const names = new Map((cols as unknown as Column[]).map((c) => [c.id, c.name]));
    const said = new Map<string, { at: number; by: string | null; text: string }[]>();
    for (const c of comments as unknown as { card_id: string; at: number; by: string | null; by_name: string | null; msg: string }[]) {
      said.set(c.card_id, [...(said.get(c.card_id) ?? []), { at: c.at, by: c.by_name ?? c.by, text: c.msg }]);
    }
    const file = {
      app: EXPORT_APP, version: 1, exportedAt: new Date().toISOString(),
      columns: (cols as unknown as Column[]).map(({ id, name, wip }) => ({ id, name, wip })),
      cards: (cards as unknown as CardRow[]).map((row) => {
        const c = cardJson(row);
        return {
          title: c.title, desc: c.desc, col: c.col, colName: names.get(c.col) ?? "", prio: c.prio, due: c.due, tema: c.tema, tag: c.tag,
          ownerIds: c.ownerIds, checklist: c.checklist, archived: c.archived, createdAt: c.createdAt, updatedAt: c.updatedAt, comments: said.get(c.id) ?? [],
        };
      }),
    };
    const response = json(file);
    response.headers.set("Content-Disposition", `attachment; filename="moljud-control-${file.exportedAt.slice(0, 10)}.json"`);
    return response;
  }));

  server.route("POST", "/api/import", admin(async (request, me) => {
    const raw = await request.text().catch(() => "");
    if (raw.length > MAX_IMPORT_CHARS) return fail(413, "TOO_LARGE", "Arquivo grande demais (o limite é 5 MB). Divida-o em partes.");
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(raw) as Record<string, unknown> | null;
    } catch { /* reported below */ }
    const list = body?.cards;
    if (!Array.isArray(list)) return invalid({ cards: "O arquivo não é uma exportação do quadro: falta a lista \"cards\"." });
    if (list.length === 0) return invalid({ cards: "O arquivo não tem nenhuma tarefa." });
    if (list.length > MAX_IMPORT_CARDS) return invalid({ cards: `O arquivo tem ${list.length} tarefas; o limite por importação é ${MAX_IMPORT_CARDS}. Divida-o em partes.` });

    let people: PersonRow[];
    try {
      await syncPeople();
      people = await db.query<PersonRow>("SELECT email, role, active FROM people WHERE active = 1");
    } catch (error) {
      return troubleResponse(error);
    }
    const cols = await columns();
    const lastId = cols.at(-1)!.id;
    const top = new Map((await db.query<{ col: string; top: number }>("SELECT col, MAX(pos) AS top FROM cards GROUP BY col")).map((r) => [r.col, r.top]));
    const now = Date.now();
    const statements: Statement[] = [];
    let ownersDropped = 0;

    for (const [index, entry] of list.entries()) {
      const item = typeof entry === "object" && entry !== null && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
      // The position and the comment count of an export are not task fields here.
      const input = readCard(item && { ...item, pos: undefined, title: item.title ?? "" });
      if ("fields" in input) return invalid({ cards: `Tarefa ${index + 1} do arquivo: ${Object.values(input.fields)[0]}` });
      const wantedName = typeof item!.colName === "string" ? item!.colName.trim().toLowerCase() : "";
      const col = cols.find((c) => c.id === input.col) ?? cols.find((c) => wantedName !== "" && c.name.toLowerCase() === wantedName) ?? cols[0];
      const wanted = (input.ownerIds ?? []).map((email) => email.toLowerCase());
      const owners = wanted.filter((email) => people.some((p) => p.email === email));
      if (owners.length < wanted.length) ownersDropped++;
      const pos = (top.get(col.id) ?? 0) + 1000;
      top.set(col.id, pos);
      const id = randomId("c");
      statements.push(
        [`INSERT INTO cards (id, title, descr, col, pos, prio, due, tema, tag, owner_id, owners, checklist, archived, done_at, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, input.title!, input.desc ?? "", col.id, pos, input.prio ?? "media", input.due ?? "", input.tema ?? "", input.tag ?? "",
          owners[0] ?? null, JSON.stringify(owners), JSON.stringify(input.checklist ?? []), item!.archived === true, col.id === lastId ? now : 0, me.id, now, now],
        log(id, me, "a", "importou a tarefa de um arquivo"));
      // Comments come back with the name of who wrote them, marked as imported.
      for (const comment of Array.isArray(item!.comments) ? (item!.comments as Record<string, unknown>[]).slice(0, 200) : []) {
        const message = text(comment?.text, 1000);
        if (!message) continue;
        const by = typeof comment.by === "string" && comment.by.trim() ? nameOf(comment.by.trim()).slice(0, 60) : "Alguém";
        statements.push(["INSERT INTO card_log (card_id, at, by, by_name, kind, msg) VALUES (?, ?, ?, ?, 'c', ?)",
          id, typeof comment.at === "number" && Number.isFinite(comment.at) ? comment.at : now, me.id, `${by} (importado)`, message]);
      }
    }
    await db.batch(statements);
    console.log(`[board] ${me.username} imported ${list.length} tasks`);
    return json({ imported: list.length, ownersDropped }, 201);
  }));

  server.route("POST", "/api/archive-done", editor(async (_request, me) => {
    const last = (await columns()).at(-1)!;
    const now = Date.now();
    const [, archived] = await db.batch([
      ["INSERT INTO card_log (card_id, at, by, kind, msg) SELECT id, ?, ?, 'a', 'arquivou' FROM cards WHERE col = ? AND archived = 0", now, me.id, last.id],
      ["UPDATE cards SET archived = 1, version = version + 1, updated_at = ? WHERE col = ? AND archived = 0 RETURNING id", now, last.id],
    ]);
    return json({ archived: archived.length });
  }));
}
