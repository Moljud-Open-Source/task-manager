import { fill, $, api, copyText, field, h, icon, problem, toast } from "./ui.js";

// The board: Board (kanban), List (table), Dashboard, for admins Users,
// and API (how to use a token). People and tokens are managed in Chancela. Data lives
// on the server; this page reloads it every few seconds.

const PRIOS = { high: "High", medium: "Medium", low: "Low" };
const PRANK = { high: 0, medium: 1, low: 2 };
const PREF_KEY = "task-manager-prefs";
const REFRESH = 15000;
/** The name of this app, from the brand in /label/label.json (the page carries it). */
const APP_NAME = document.querySelector('meta[name="application-name"]')?.content || document.title;
const VIEWS = ["board", "list", "dashboard", "users", "api"];
const STATUS = { loading: "Connecting…", ok: "Saved on the server", saving: "Saving…", slow: "No answer, the data may be out of date" };

let me = null;
let columns = [];
let cards = new Map();
let people = new Map();
let chancela = null; // { url, listed }: where people and API tokens are managed
let view = "board";
let search = "";
let showArchived = false;
let modal = null; // { el, close }
let addingIn = null; // column id with the inline "new task" form open
const prefs = { prio: "all", due: "", owner: "all", topic: "all", tag: "all", sort: "manual", listSort: { key: "due", dir: 1 }, theme: "" };

try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || "{}"));
} catch { /* preferences are optional */ }
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch { /* preferences are optional */ }
}

// What the person may do follows `role` and the flags of this app in Chancela, as the
// server reports in `me.can`: an administrator does everything; tasks.editAll creates,
// edits, moves, completes, comments, archives and duplicates; tasks.complete completes;
// tasks.readAll only sees. The server enforces it: this only hides what is not allowed.
const isAdmin = () => !!(me && me.can && me.can.admin);
const canEdit = () => !!(me && me.can && me.can.edit);
const canComplete = () => !!(me && me.can && me.can.complete);
/** For the list of who can be put in charge: "admin" is an administrator, "basic" someone with tasks.complete. */
const ROLE_LABEL = { admin: "Administrator", basic: "Can complete" };
const myAccess = () => isAdmin() ? "administrator" : canEdit() ? "edits tasks" : canComplete() ? "completes tasks" : "read only";
const onBoard = () => view !== "users" && view !== "api";

// ---- Dates ----

function isoDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const today = () => isoDay(new Date());
function plusDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return isoDay(d);
}
/** A due date ("2030-01-31") as a local date. */
function dateOf(due) {
  const [y, m, d] = due.split("-").map(Number);
  return new Date(y, m - 1, d);
}
const dayMonth = (due) => dateOf(due).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fullDate = (due) => dateOf(due).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function dueInfo(card) {
  if (!card.due) return null;
  const now = new Date();
  const diff = Math.round((dateOf(card.due) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const label = diff === 0 ? "today" : diff === 1 ? "tomorrow" : dayMonth(card.due);
  return { label, late: diff < 0 && !isDone(card) };
}
function relTime(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ---- Rules ----

const lastCol = () => columns[columns.length - 1].id;
const colOf = (card) => (columns.some((c) => c.id === card.col) ? card.col : columns[0].id);
const colName = (id) => (columns.find((c) => c.id === id) || { name: "?" }).name;
const isDone = (card) => colOf(card) === lastCol();
const isLate = (card) => !!card.due && !isDone(card) && card.due < today();
// A task can have several people in charge. Ids of removed people are skipped.
const ownersOf = (card) => (card.ownerIds || []).filter((id) => people.has(id)).map((id) => people.get(id));
const ownerName = (card) => ownersOf(card).map((p) => p.username).join(", ");
const initials = (name) => {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0] || "?")[0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
};
const active = () => [...cards.values()].filter((c) => !c.archived);
const checkDone = (card) => card.checklist.filter((i) => i.done).length;

function matches(card) {
  if (prefs.prio !== "all" && card.prio !== prefs.prio) return false;
  if (prefs.due) {
    if (!card.due || isDone(card)) return false;
    if (prefs.due === "late" && !(card.due < today())) return false;
    if (prefs.due === "today" && card.due !== today()) return false;
    if (prefs.due === "week" && !(card.due >= today() && card.due <= plusDays(7))) return false;
  }
  if (prefs.owner !== "all" && !(prefs.owner === "__none" ? ownersOf(card).length === 0 : ownersOf(card).some((p) => p.id === prefs.owner))) return false;
  if (prefs.topic !== "all" && (card.topic.toLowerCase() || "__none") !== prefs.topic) return false;
  if (prefs.tag !== "all" && (card.tag.toLowerCase() || "__none") !== prefs.tag) return false;
  if (search) {
    const hay = [card.title, card.desc, card.topic, card.tag, ownerName(card), ...card.checklist.map((i) => i.text)].join("\n").toLowerCase();
    if (!hay.includes(search)) return false;
  }
  return true;
}
const filtering = () => prefs.prio !== "all" || !!prefs.due || prefs.owner !== "all" || prefs.topic !== "all" || prefs.tag !== "all" || !!search;

function boardOrder(a, b) {
  if (prefs.sort === "due") return (a.due || "9999-99-99").localeCompare(b.due || "9999-99-99") || a.pos - b.pos;
  if (prefs.sort === "prio") return PRANK[a.prio] - PRANK[b.prio] || a.pos - b.pos;
  return a.pos - b.pos;
}

// ---- Server ----

let pending = 0;
let failures = 0;
function setStatus(state) {
  $("status").dataset.s = state === "ok" ? "cloud" : state;
  $("status-text").textContent = STATUS[state];
}

/** A call that changes data. Shows a message on failure and returns the result. */
async function send(method, path, body) {
  pending++;
  setStatus("saving");
  const result = await api(method, path, body);
  pending--;
  if (result.status === 401) return location.assign("/"), result;
  if (pending === 0) setStatus(result.status === 0 ? "slow" : "ok");
  if (!result.ok && result.status !== 409) toast(result.status === 0 ? "Could not save. Try again." : problem(result));
  return result;
}

function putCard(card) {
  cards.set(card.id, card);
  render();
}

async function load() {
  if (pending > 0) return;
  const result = await api("GET", "/api/board");
  // Signed out, or without access: the front page signs in again or says why not.
  if (result.status === 401 || (result.status === 403 && result.error && result.error.code === "NO_ROLE")) return location.assign("/");
  if (!result.ok) {
    if (++failures >= 2) setStatus("slow");
    return;
  }
  if (pending > 0) return; // a change went out while we were reading: its answer is newer
  failures = 0;
  me = result.data.me;
  chancela = result.data.chancela;
  columns = result.data.columns;
  cards = new Map(result.data.cards.map((c) => [c.id, c]));
  people = new Map(result.data.people.map((p) => [p.id, p]));
  setStatus("ok");
  render();
}

// ---- Rendering ----

function render() {
  if (!me) return;
  fill($("me"), h("i", { class: "av" }, initials(me.username)), h("span", { class: "who-name" }, `${me.username} · ${myAccess()}`));
  document.querySelector('.tab[data-view="users"]').hidden = !isAdmin();
  if (view === "users" && !isAdmin()) view = "board";
  for (const tab of document.querySelectorAll(".tab")) tab.setAttribute("aria-selected", String(tab.dataset.view === view));
  for (const name of VIEWS) $(`view-${name}`).hidden = name !== view;
  $("board-tools").hidden = !onBoard();
  $("new-card").hidden = !onBoard() || !canEdit();
  $("sort-by").hidden = view !== "board";
  $("import-all").hidden = !isAdmin();
  renderFilters();
  renderStats();
  if (view === "board") renderBoard();
  else if (view === "list") renderList();
  else if (view === "dashboard") renderDash();
  else if (view === "users") renderUsers();
  else renderTokens();
}

function fillSelect(select, allLabel, noneLabel, options, current) {
  fill(select, h("option", { value: "all" }, allLabel), ...options.map(([value, label]) => h("option", { value }, label)), h("option", { value: "__none" }, noneLabel));
  select.value = current;
  if (select.value !== current) return "all";
  return current;
}

function renderFilters() {
  const all = [...cards.values()];
  const distinct = (key) => [...new Map(all.filter((c) => c[key]).map((c) => [c[key].toLowerCase(), c[key]])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const owners = [...new Set(all.flatMap((c) => ownersOf(c).map((p) => p.id)))].map((id) => [id, people.get(id).username]).sort((a, b) => a[1].localeCompare(b[1]));
  prefs.owner = fillSelect($("owner-filter"), "Everyone in charge", "Nobody in charge", owners, prefs.owner);
  prefs.topic = fillSelect($("topic-filter"), "All topics", "No topic", distinct("topic"), prefs.topic);
  prefs.tag = fillSelect($("tag-filter"), "All tags", "No tag", distinct("tag"), prefs.tag);
  for (const chip of $("chips").children) chip.setAttribute("aria-pressed", String(chip.dataset.prio === prefs.prio));
  for (const chip of $("due-chips").children) chip.setAttribute("aria-pressed", String(chip.dataset.due === prefs.due));
  $("sort-by").value = prefs.sort;
  $("clear-filters").hidden = !filtering();
}

function renderStats() {
  const list = active();
  const done = list.filter(isDone).length;
  const doing = list.filter((c) => colOf(c) !== columns[0].id && !isDone(c)).length;
  const late = list.filter(isLate).length;
  const soon = list.filter((c) => c.due && !isDone(c) && !isLate(c) && c.due <= plusDays(7)).length;
  const pct = list.length ? Math.round((done / list.length) * 100) : 0;
  const part = (n, label, cls) => h("span", { class: cls }, h("b", null, n), ` ${label}`);
  fill($("stats"), 
    part(list.length, list.length === 1 ? "active task" : "active tasks"), part(doing, "in progress"),
    part(late, "overdue", late > 0 ? "late" : ""), part(soon, "due in 7 days"), part(`${pct}%`, "done"));
  $("bar").style.width = `${pct}%`;
}

function prioPill(card) {
  return h("span", { class: `prio p-${card.prio}` }, PRIOS[card.prio]);
}
function avatar(card) {
  const list = ownersOf(card);
  if (list.length === 0) return null;
  const name = ownerName(card);
  return h("span", { class: "who", title: name }, h("span", { class: "avs" }, ...list.slice(0, 3).map((p) => h("i", { class: "av" }, initials(p.username)))),
    h("span", { class: "who-name" }, list.length > 3 ? `${list[0].username} +${list.length - 1}` : name));
}

// ---- Board ----

let dragging = null;

function cardEl(card) {
  const due = dueInfo(card);
  const index = columns.findIndex((c) => c.id === colOf(card));
  const total = card.checklist.length, done = checkDone(card);
  const move = (direction) => (event) => {
    event.stopPropagation();
    moveCard(card, columns[index + direction].id);
  };
  const mini = total ? h("div", { class: "mini" }, h("i", { style: { width: `${Math.round((done / total) * 100)}%` } })) : null;
  return h("article", {
    class: `card pr-${card.prio}${isLate(card) ? " is-late" : ""}${isDone(card) ? " done" : ""}`, tabIndex: 0, draggable: canEdit(), data: { id: card.id },
    onclick: () => openCard(card.id),
    onkeydown: (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
        event.preventDefault();
        openCard(card.id);
      }
    },
    ondragstart: (event) => {
      dragging = card.id;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.id);
      event.currentTarget.classList.add("dragging");
    },
    ondragend: (event) => {
      dragging = null;
      event.currentTarget.classList.remove("dragging");
      for (const line of document.querySelectorAll(".drop-line")) line.remove();
    },
  },
    h("div", { class: "card-top" }, prioPill(card), card.topic ? h("span", { class: "topic" }, card.topic) : null, card.tag ? h("span", { class: "tag" }, card.tag) : null),
    h("h3", { class: "card-title" }, card.title || "Untitled"),
    card.desc ? h("p", { class: "card-desc" }, card.desc) : null,
    mini,
    h("div", { class: "card-foot" },
      due ? h("span", { class: `meta${due.late ? " late" : ""}` }, icon("cal", 13), `${due.late ? "Overdue · " : ""}${due.label}`) : null,
      total ? h("span", { class: `meta${done === total ? " ok" : ""}` }, icon("check", 13), `${done}/${total}`) : null,
      card.comments ? h("span", { class: "meta" }, icon("chat", 13), card.comments) : null,
      avatar(card),
      canEdit() ? h("span", { class: "moves" },
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Move to the previous column", disabled: index === 0, onclick: move(-1) }, icon("left")),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Move to the next column", disabled: index === columns.length - 1, onclick: move(1) }, icon("right")))
        : canComplete() && !isDone(card) ? h("span", { class: "moves" },
          h("button", { class: "icon-btn", type: "button", title: "Complete task", ariaLabel: "Complete task", onclick: (event) => { event.stopPropagation(); moveCard(card, columns.at(-1).id); } }, icon("check")))
          : null));
}

function colEl(column, isLast) {
  const all = active().filter((c) => colOf(c) === column.id);
  const shown = all.filter(matches).sort(boardOrder);
  const over = column.wip > 0 && all.length > column.wip;
  const body = h("div", { class: "col-body", data: { col: column.id } }, ...shown.map(cardEl));
  if (shown.length === 0) body.append(h("p", { class: "empty" }, filtering() ? "No tasks match this filter." : "No tasks here."));

  const dropIndex = (event) => {
    const items = [...body.querySelectorAll(".card:not(.dragging)")];
    const at = items.findIndex((el) => event.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2);
    return { items, at: at < 0 ? items.length : at };
  };
  body.addEventListener("dragover", (event) => {
    if (!dragging) return;
    event.preventDefault();
    for (const line of document.querySelectorAll(".drop-line")) line.remove();
    const { items, at } = dropIndex(event);
    const line = h("div", { class: "drop-line" });
    if (at >= items.length) body.append(line);
    else items[at].before(line);
  });
  body.addEventListener("drop", (event) => {
    if (!dragging) return;
    event.preventDefault();
    const card = cards.get(dragging);
    const { items, at } = dropIndex(event);
    if (!card) return;
    if (prefs.sort !== "manual") {
      if (colOf(card) !== column.id) moveCard(card, column.id);
      return;
    }
    const before = items[at - 1] ? cards.get(items[at - 1].dataset.id).pos : null;
    const after = items[at] ? cards.get(items[at].dataset.id).pos : null;
    const pos = before !== null && after !== null ? (before + after) / 2 : before !== null ? before + 1000 : after !== null ? after - 1000 : 1000;
    moveCard(card, column.id, pos);
  });

  let footer = null;
  if (!canEdit()) addingIn = null;
  else if (addingIn === column.id) {
    const input = h("input", { placeholder: "Task title", maxLength: 140, ariaLabel: "Title of the new task" });
    const cancel = () => {
      addingIn = null;
      renderBoard();
    };
    footer = h("form", {
      class: "add-form",
      onsubmit: async (event) => {
        event.preventDefault();
        const title = input.value.trim();
        if (!title) return input.focus();
        const result = await send("POST", "/api/cards", { title, col: column.id });
        if (result.ok) {
          putCard(result.data.card);
          wipWarn(column.id);
        }
      },
      onkeydown: (event) => event.key === "Escape" && cancel(),
    }, input, h("div", { class: "add-actions" }, h("button", { class: "btn primary sm", type: "submit" }, "Add"), h("button", { class: "btn ghost sm", type: "button", onclick: cancel }, "Cancel")));
    setTimeout(() => input.focus());
  } else {
    footer = h("button", {
      class: "add-task", type: "button",
      onclick: () => {
        addingIn = column.id;
        renderBoard();
      },
    }, icon("plus", 14), "Add task");
  }

  return h("section", { class: `col${over ? " over-wip" : ""}`, ariaLabel: column.name },
    h("div", { class: "col-head" },
      h("h2", { class: "col-name" }, column.name),
      h("span", { class: `count${over ? " warn" : ""}` }, column.wip > 0 ? `${all.length}/${column.wip}` : all.length),
      h("span", { class: "grow" }),
      isLast && canEdit() ? h("button", { class: "icon-btn", type: "button", title: "Archive completed tasks", ariaLabel: "Archive completed tasks", onclick: archiveDone }, icon("archive")) : null,
      isAdmin() ? h("button", { class: "icon-btn", type: "button", title: "Edit column", ariaLabel: `Edit column ${column.name}`, onclick: () => openColumn(column) }, icon("edit")) : null),
    body, footer);
}

function renderBoard() {
  const scroll = $("view-board").scrollLeft;
  fill($("view-board"), 
    ...columns.map((c, i) => colEl(c, i === columns.length - 1)),
    isAdmin() ? h("button", { class: "add-col", type: "button", onclick: () => openColumn(null) }, icon("plus", 14), "New column") : null);
  $("view-board").scrollLeft = scroll;
}

function wipWarn(colId) {
  const column = columns.find((c) => c.id === colId);
  const count = active().filter((c) => colOf(c) === colId).length;
  if (column && column.wip > 0 && count > column.wip) toast(`"${column.name}" is over its limit of ${column.wip} tasks (${count}).`);
}

async function moveCard(card, col, pos) {
  const body = pos === undefined ? { col } : { col, pos };
  const result = await send("PATCH", `/api/cards/${card.id}`, body);
  if (!result.ok) return load();
  putCard(result.data.card);
  if (col !== card.col) wipWarn(col);
}

async function archiveDone() {
  const result = await send("POST", "/api/archive-done");
  if (!result.ok) return;
  const count = result.data.archived;
  toast(count === 0 ? "No completed tasks to archive." : `${count} ${count === 1 ? "task" : "tasks"} archived. See them in the List.`);
  pending = 0;
  load();
}

// ---- List ----

const LIST_COLS = [["title", "Task"], ["col", "Column"], ["prio", "Priority"], ["owner", "In charge"], ["due", "Due"], ["topic", "Topic"], ["tag", "Tag"], ["check", "Checklist"], ["updated", "Updated"]];

function listRows() {
  const { key, dir } = prefs.listSort;
  const textKey = (value) => value.toLowerCase() || "￿";
  const value = (c) => ({
    title: textKey(c.title), col: columns.findIndex((x) => x.id === colOf(c)), prio: PRANK[c.prio], owner: textKey(ownerName(c)), due: c.due || "9999",
    topic: textKey(c.topic), tag: textKey(c.tag), check: c.checklist.length ? checkDone(c) / c.checklist.length : -1, updated: c.updatedAt,
  })[key];
  return [...cards.values()].filter((c) => (showArchived || !c.archived) && matches(c)).sort((a, b) => {
    const x = value(a), y = value(b);
    return (x < y ? -1 : x > y ? 1 : 0) * dir || a.pos - b.pos;
  });
}

function renderList() {
  const rows = listRows();
  const archivedCount = [...cards.values()].filter((c) => c.archived).length;
  const toggle = h("input", { type: "checkbox", checked: showArchived, onchange: (event) => { showArchived = event.target.checked; renderList(); } });
  const head = LIST_COLS.map(([key, label]) => {
    const current = prefs.listSort.key === key;
    return h("th", null, h("button", {
      type: "button", ariaSort: current ? (prefs.listSort.dir === 1 ? "ascending" : "descending") : "none",
      onclick: () => {
        prefs.listSort = current ? { key, dir: -prefs.listSort.dir } : { key, dir: key === "updated" ? -1 : 1 };
        savePrefs();
        renderList();
      },
    }, label, current ? (prefs.listSort.dir === 1 ? " ↑" : " ↓") : ""));
  });
  const body = rows.map((c) => h("tr", { class: c.archived ? "arch" : "", tabIndex: 0, onclick: () => openCard(c.id), onkeydown: (event) => event.key === "Enter" && openCard(c.id) },
    h("td", { class: "t" }, c.title || "Untitled", c.archived ? h("span", { class: "pill", style: { marginLeft: "8px" } }, "Archived") : null),
    h("td", null, colName(colOf(c))),
    h("td", null, prioPill(c)),
    h("td", null, ownerName(c) || "—"),
    h("td", { class: "mono" }, c.due ? h("span", { class: isLate(c) ? "late" : "" }, `${c.due}${isLate(c) ? " · overdue" : ""}`) : "—"),
    h("td", null, c.topic || "—"),
    h("td", null, c.tag || "—"),
    h("td", { class: "mono" }, c.checklist.length ? `${checkDone(c)}/${c.checklist.length}` : "—"),
    h("td", { class: "mono" }, relTime(c.updatedAt))));
  fill($("view-list"), 
    h("div", { class: "list-bar" },
      h("span", { class: "note" }, `${rows.length} ${rows.length === 1 ? "task" : "tasks"}${filtering() ? " in the filter" : ""}`),
      h("span", { class: "grow" }),
      h("label", { class: "note", style: { display: "inline-flex", gap: "6px", alignItems: "center" } }, toggle, `Show archived (${archivedCount})`),
      h("button", { class: "btn sm", type: "button", onclick: copyTable }, icon("copy", 14), "Copy for a spreadsheet")),
    h("div", { class: "list-wrap" }, h("table", null, h("thead", null, h("tr", null, ...head)),
      h("tbody", null, ...(body.length ? body : [h("tr", null, h("td", { colSpan: LIST_COLS.length, class: "muted" }, "No tasks to show."))])))));
}

async function copyTable() {
  const flat = (value) => String(value || "").replace(/[\t\r\n]+/g, " ");
  const lines = [["Task", "Column", "Priority", "In charge", "E-mail", "Due", "Topic", "Tag", "Checklist", "Archived", "Description"].join("\t")];
  for (const c of listRows()) {
    const list = ownersOf(c);
    lines.push([c.title, colName(colOf(c)), PRIOS[c.prio], list.map((p) => p.username).join(", "), list.map((p) => p.email).join(", "), c.due, c.topic, c.tag,
      c.checklist.length ? `${checkDone(c)}/${c.checklist.length}` : "", c.archived ? "Yes" : "", c.desc].map(flat).join("\t"));
  }
  const text = lines.join("\n");
  if (await copyText(text)) toast("Table copied. Paste it into the spreadsheet.");
  else openCopy(text);
}

// ---- Import ----

/** Asks for a file exported by this board and, after a confirmation, adds its tasks. */
function pickImport() {
  const input = h("input", { type: "file", accept: ".json,application/json" });
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    let data = null;
    try {
      data = JSON.parse(await file.text());
    } catch { /* reported below */ }
    const list = data && Array.isArray(data.cards) ? data.cards : null;
    if (!list || list.length === 0) return toast("This file is not an export of the board, or it has no tasks.");
    const go = h("button", { class: "btn primary", type: "button" }, "Import");
    go.addEventListener("click", async () => {
      go.disabled = true;
      const result = await send("POST", "/api/import", { cards: list });
      if (!result.ok) return (go.disabled = false);
      closeModal();
      const { imported, ownersDropped } = result.data;
      toast(`${imported} ${imported === 1 ? "task" : "tasks"} imported.${ownersDropped ? ` ${ownersDropped} lost a person in charge who has no access to the board.` : ""}`);
      pending = 0;
      load();
    });
    openModal(h("div", { class: "modal small", role: "dialog", ariaModal: "true" },
      h("h2", null, "Import tasks"),
      h("p", { class: "note" }, `The file "${file.name}" has ${list.length} ${list.length === 1 ? "task" : "tasks"}. They will be added as new tasks: nothing already on the board is changed or deleted. Importing the same file twice duplicates the tasks.`),
      h("p", { class: "note" }, "Each task goes to the column with the same name; if there is none here, it goes to the first column."),
      h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancel"), go)));
  });
  input.click();
}

// ---- Dashboard ----

function renderDash() {
  const list = active().filter(matches);
  const open = list.filter((c) => !isDone(c));
  const late = open.filter(isLate);
  const soon = open.filter((c) => c.due && !isLate(c) && c.due <= plusDays(7));
  const weekAgo = Date.now() - 7 * 86400000;
  const doneWeek = [...cards.values()].filter((c) => matches(c) && c.doneAt >= weekAgo && c.doneAt > 0).length;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const kpi = (label, value, sub, alert) => h("div", { class: `kpi${alert ? " alert" : ""}` }, h("div", { class: "k-l" }, label), h("div", { class: "k-v" }, value), h("div", { class: "k-s" }, sub));
  const bar = (name, parts, total, scale) => h("div", { class: "hbar" },
    h("span", { class: "n", title: name }, name),
    h("span", { class: "track" }, ...parts.map(([n, color]) => h("i", { style: { width: `${scale ? (n / scale) * 100 : 0}%`, background: color } }))),
    h("span", { class: "v" }, total));
  const legend = (...items) => h("div", { class: "legend" }, ...items.map(([label, color]) => h("span", null, h("i", { style: { background: color } }), label)));

  const perCol = columns.map((c) => {
    const inCol = list.filter((x) => colOf(x) === c.id);
    return { name: c.wip > 0 ? `${c.name} (limit ${c.wip})` : c.name, late: inCol.filter(isLate).length, total: inCol.length, wip: c.wip };
  });
  const colScale = Math.max(1, ...perCol.map((c) => Math.max(c.total, c.wip)));

  const byOwner = new Map();
  for (const c of open) {
    // A task with several people in charge counts once for each of them.
    const keys = ownersOf(c).map((p) => p.id);
    for (const key of keys.length ? keys : [""]) {
      const entry = byOwner.get(key) || { name: key ? people.get(key).username : "Nobody in charge", total: 0, late: 0 };
      entry.total++;
      if (isLate(c)) entry.late++;
      byOwner.set(key, entry);
    }
  }
  const owners = [...byOwner.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const ownerScale = Math.max(1, ...owners.map((o) => o.total));

  const upcoming = open.filter((c) => c.due).sort((a, b) => a.due.localeCompare(b.due) || PRANK[a.prio] - PRANK[b.prio]).slice(0, 10);
  const prioScale = Math.max(1, ...Object.keys(PRIOS).map((p) => open.filter((c) => c.prio === p).length));

  fill($("view-dashboard"), 
    filtering() ? h("p", { class: "muted", style: { marginTop: "14px" } }, "The dashboard shows only the tasks of the current filter.") : null,
    h("div", { class: "dash" },
      h("div", { class: "kpis" },
        kpi("Open", open.length, `${pct(list.length - open.length, list.length)}% of all done`),
        kpi("Overdue", late.length, `${pct(late.length, open.length)}% of the open ones`, late.length > 0),
        kpi("Due in 7 days", soon.length, "not counting the overdue ones"),
        kpi("Done this week", doneWeek, "last 7 days, archived included"),
        kpi("Nobody in charge", open.filter((c) => !ownerName(c)).length, "open tasks")),
      h("section", { class: "panel" }, h("h3", null, "By column"), legend(["On time", "var(--ink-3)"], ["Overdue", "var(--late)"]),
        ...perCol.map((c) => bar(c.name, [[c.total - c.late, "var(--ink-3)"], [c.late, "var(--late)"]], c.total, colScale))),
      h("section", { class: "panel" }, h("h3", null, "By person in charge (open)"), legend(["On time", "var(--accent)"], ["Overdue", "var(--late)"]),
        ...(owners.length ? owners.slice(0, 10).map((o) => bar(o.name, [[o.total - o.late, "var(--accent)"], [o.late, "var(--late)"]], o.total, ownerScale)) : [h("p", { class: "muted" }, "No open tasks.")]),
        owners.length > 10 ? h("p", { class: "muted" }, `+ ${owners.length - 10} more people`) : null),
      h("section", { class: "panel" }, h("h3", null, "Upcoming due dates"),
        upcoming.length ? h("ul", { class: "up" }, ...upcoming.map((c) => h("li", { tabIndex: 0, onclick: () => openCard(c.id), onkeydown: (event) => event.key === "Enter" && openCard(c.id) },
          h("span", { class: `d${isLate(c) ? " late" : ""}` }, isLate(c) ? `${dayMonth(c.due)} !` : dueInfo(c).label),
          h("span", { class: "ti" }, c.title), prioPill(c), ownersOf(c).length ? h("i", { class: "av", title: ownerName(c) }, initials(ownersOf(c)[0].username)) : null)))
          : h("p", { class: "muted" }, "No open tasks with a due date.")),
      h("section", { class: "panel" }, h("h3", null, "Open by priority"),
        ...[["high", "var(--accent)"], ["medium", "var(--mid)"], ["low", "var(--ink-3)"]].map(([p, color]) => {
          const n = open.filter((c) => c.prio === p).length;
          return bar(PRIOS[p], [[n, color]], n, prioScale);
        }))));
}

// ---- Modals ----

function closeModal() {
  if (!modal) return;
  modal.remove();
  modal = null;
}

function openModal(content) {
  closeModal();
  modal = h("div", { class: "overlay", onmousedown: (event) => event.target === modal && closeModal() }, content);
  $("modals").append(modal);
}

function openCopy(text) {
  const box = h("textarea", { class: "copybox", readOnly: true, value: text });
  openModal(h("div", { class: "modal", role: "dialog", ariaModal: "true" },
    h("h2", null, "Copy"), h("p", { class: "note" }, "Select the text below and copy it (Ctrl+C or ⌘C)."), box,
    h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeModal }, "Close"))));
  box.select();
}

function openCard(id, presetCol) {
  const card = id ? cards.get(id) : null;
  if (id && !card) return;
  const isNew = !card;
  let checklist = card ? card.checklist.map((i) => ({ ...i })) : [];

  const title = h("input", { maxLength: 140, required: true, autocomplete: "off", value: card ? card.title : "" });
  const desc = h("textarea", { rows: 3, maxLength: 2000, value: card ? card.desc : "" });
  const col = h("select", null, ...columns.map((c) => h("option", { value: c.id }, c.name)));
  col.value = card ? colOf(card) : presetCol || columns[0].id;
  const prio = h("select", null, ...Object.entries(PRIOS).map(([value, label]) => h("option", { value }, label)));
  prio.value = card ? card.prio : "medium";
  // People in charge: tick as many as needed. A deactivated person already on the task stays listed.
  const chosen = new Set(card ? card.ownerIds || [] : []);
  const selectable = [...people.values()].filter((p) => p.status === "active" || chosen.has(p.id));
  const owner = h("div", { class: "owners", role: "group", ariaLabel: "People in charge" },
    ...(selectable.length ? selectable.map((p) => h("label", { class: "owner-opt" },
      h("input", { type: "checkbox", value: p.id, checked: chosen.has(p.id) }),
      `${p.username}${p.status !== "active" ? " (no access)" : ""}`)) : [h("span", { class: "note" }, "No active users.")]));
  const ownerIds = () => [...owner.querySelectorAll("input:checked")].map((box) => box.value);
  const all = [...cards.values()];
  const options = (key) => [...new Set(all.map((c) => c[key]).filter(Boolean))].sort().map((v) => h("option", { value: v }));
  const topic = h("input", { maxLength: 30, placeholder: "E.g. Product", autocomplete: "off", value: card ? card.topic : "" });
  topic.setAttribute("list", "topics-dl");
  const tag = h("input", { maxLength: 24, placeholder: "E.g. Platform", autocomplete: "off", value: card ? card.tag : "" });
  tag.setAttribute("list", "tags-dl");
  const due = h("input", { type: "date", value: card ? card.due : "" });

  // Checklist
  const clCount = h("span", { class: "meta" });
  const clBar = h("div", { class: "mini", hidden: true }, h("i"));
  const clList = h("ul", { class: "cl" });
  const clNew = h("input", { maxLength: 140, placeholder: "Add an item", ariaLabel: "New checklist item", autocomplete: "off" });
  function renderChecklist() {
    const done = checklist.filter((i) => i.done).length;
    clCount.textContent = checklist.length ? `${done}/${checklist.length}` : "";
    clBar.hidden = checklist.length === 0;
    clBar.firstChild.style.width = checklist.length ? `${Math.round((done / checklist.length) * 100)}%` : "0";
    fill(clList, ...checklist.map((item) => h("li", { class: item.done ? "dn" : "" },
      h("input", { type: "checkbox", checked: item.done, ariaLabel: item.text, onchange: (event) => { item.done = event.target.checked; renderChecklist(); } }),
      h("span", { class: "txt" }, item.text),
      h("button", { class: "icon-btn", type: "button", ariaLabel: `Remove ${item.text}`, onclick: () => { checklist = checklist.filter((i) => i !== item); renderChecklist(); } }, icon("x", 14)))));
    renderReminder();
  }
  function addItem() {
    const text = clNew.value.trim();
    if (!text) return;
    if (checklist.length >= 50) return toast("The checklist takes up to 50 items.");
    checklist.push({ id: `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text, done: false });
    clNew.value = "";
    renderChecklist();
  }
  clNew.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    addItem();
  });

  // Comments and history
  const logList = h("ul", { class: "log" });
  const cmText = h("textarea", { rows: 2, maxLength: 1000, placeholder: "Write a comment", ariaLabel: "Comment" });
  async function loadLog() {
    if (isNew) return fill(logList, h("li", { class: "a" }, "The history starts when the task is saved."));
    const result = await api("GET", `/api/cards/${card.id}/log`);
    if (!result.ok) return;
    const items = result.data.log;
    fill(logList, ...(items.length ? items.map((e) => h("li", null,
      h("span", { class: "by" }, e.by || "Someone"), e.k === "a" ? h("span", { class: "a" }, ` ${e.m}`) : null, h("span", { class: "when" }, relTime(e.t)),
      e.k === "c" ? h("div", { class: "c" }, e.m) : null)) : [h("li", { class: "a" }, "No entries yet.")]));
  }
  async function addComment() {
    const text = cmText.value.trim();
    if (!text) return cmText.focus();
    const result = await send("POST", `/api/cards/${card.id}/comments`, { text });
    if (!result.ok) return;
    cmText.value = "";
    cards.set(card.id, { ...cards.get(card.id), comments: result.data.card.comments, updatedAt: result.data.card.updatedAt });
    render();
    loadLog();
  }

  // E-mail reminder: built from what is on the form now. The app sends nothing by itself.
  const remTo = h("p", { class: "note" });
  const remMail = h("a", { class: "btn primary sm", hidden: true }, "Open e-mail");
  function reminder() {
    const chosenPeople = ownerIds().map((id) => people.get(id)).filter(Boolean);
    const pendingItems = checklist.filter((i) => !i.done).map((i) => `- ${i.text}`);
    const lines = [`Hello${chosenPeople.length ? `, ${chosenPeople.map((p) => p.username).join(", ")}` : ""}!`, "", `A reminder about the task "${title.value.trim() || "Untitled"}".`,
      `Due: ${due.value ? fullDate(due.value) : "no due date"}`, `Priority: ${PRIOS[prio.value]}`, `Status: ${colName(col.value)}`];
    if (pendingItems.length) lines.push("", "Pending items:", ...pendingItems);
    if (desc.value.trim()) lines.push("", `Details: ${desc.value.trim()}`);
    lines.push("", `Reminder created in ${APP_NAME}.`);
    return { to: chosenPeople.map((p) => p.email).join(","), subject: `Reminder: ${title.value.trim() || "Untitled"}`, body: lines.join("\r\n") };
  }
  function renderReminder() {
    const { to, subject, body } = reminder();
    remTo.textContent = to ? `To: ${to.split(",").join(", ")}` : "Choose a person in charge to prepare the message.";
    remMail.hidden = !to;
    if (to) remMail.href = `mailto:${to.split(",").map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  for (const el of [title, desc, col, prio, owner, due]) el.addEventListener("input", renderReminder);

  const error = h("p", { class: "err", role: "alert", hidden: true });
  const del = h("button", { class: "btn danger", type: "button" }, "Delete");
  let delArmed = false;
  del.addEventListener("click", async () => {
    if (!delArmed) {
      delArmed = true;
      del.textContent = "Confirm delete";
      setTimeout(() => { delArmed = false; del.textContent = "Delete"; }, 3000);
      return;
    }
    const result = await send("DELETE", `/api/cards/${card.id}`);
    if (!result.ok && result.status !== 404) return;
    cards.delete(card.id);
    closeModal();
    render();
    toast("Task deleted.");
  });

  const form = h("form", {
    class: "modal", role: "dialog", ariaModal: "true", noValidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      if (!canEdit()) return;
      if (!title.value.trim()) {
        toast("Give the task a title.");
        return title.focus();
      }
      addItem(); // text left in the "new item" box is saved too
      const body = { title: title.value.trim(), desc: desc.value.trim(), col: col.value, prio: prio.value, ownerIds: ownerIds(), topic: topic.value.trim(), tag: tag.value.trim(), due: due.value, checklist };
      const result = isNew ? await send("POST", "/api/cards", body) : await send("PATCH", `/api/cards/${card.id}`, { ...body, version: card.version });
      if (result.status === 409 && result.data && result.data.card) {
        cards.set(card.id, result.data.card);
        render();
        openCard(card.id);
        return toast("Someone else changed this task. The current version is open now: make your change again.");
      }
      if (result.status === 404) {
        cards.delete(card.id);
        closeModal();
        return render();
      }
      if (!result.ok) return;
      closeModal();
      putCard(result.data.card);
      if (isNew || card.col !== result.data.card.col) wipWarn(result.data.card.col);
    },
  },
    h("h2", null, isNew ? "New task" : canEdit() ? "Edit task" : "Task"),
    canEdit() ? null : h("p", { class: "note" }, canComplete() ? "Your profile sees the tasks and can complete them, but not edit them." : "Your profile can only view the tasks."),
    field("Title", title),
    field("Description", desc),
    h("div", { class: "row2" }, field("Column", col), field("Priority", prio)),
    h("div", { class: "row2" }, field("People in charge", owner), field("Due date", due)),
    h("div", { class: "row2" }, field("Topic", topic), field("Tag", tag)),
    h("datalist", { id: "topics-dl" }, ...options("topic")), h("datalist", { id: "tags-dl" }, ...options("tag")),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "Checklist ", clCount), clBar, clList,
      h("div", { class: "inline" }, clNew, h("button", { class: "btn sm", type: "button", onclick: addItem }, "Add"))),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "Comments and history"),
      isNew ? h("p", { class: "note" }, "Save the task to comment on it.")
        : !canEdit() ? null : h("div", null, cmText, h("div", { class: "actions", style: { marginTop: "8px" } }, h("span", { class: "grow" }), h("button", { class: "btn sm", type: "button", onclick: addComment }, "Comment"))),
      logList),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "E-mail reminder"), remTo,
      h("div", { class: "actions" }, remMail,
        h("button", { class: "btn sm", type: "button", onclick: async () => { const r = reminder(); if (await copyText(`${r.subject}\r\n\r\n${r.body}`)) toast("Reminder copied."); else openCopy(`${r.subject}\n\n${r.body.replace(/\r/g, "")}`); } }, "Copy reminder")),
      h("p", { class: "note" }, "The board sends no e-mail by itself. The button opens your e-mail app with the message ready; if nothing opens, copy the reminder and paste it into an e-mail.")),
    error,
    h("div", { class: "actions" },
      !isNew && isAdmin() ? del : null,
      !isNew && canEdit() ? h("button", {
        class: "btn ghost sm", type: "button",
        onclick: async () => {
          const result = await send("POST", `/api/cards/${card.id}/archive`, { archived: !card.archived });
          if (!result.ok) return;
          closeModal();
          putCard(result.data.card);
          toast(result.data.card.archived ? 'Task archived. See it in the List with "Show archived".' : "Task back on the board.");
        },
      }, card.archived ? "Unarchive" : "Archive") : null,
      !isNew && canEdit() ? h("button", {
        class: "btn ghost sm", type: "button",
        onclick: async () => {
          const result = await send("POST", `/api/cards/${card.id}/duplicate`);
          if (!result.ok) return;
          putCard(result.data.card);
          openCard(result.data.card.id);
        },
      }, "Duplicate") : null,
      h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", data: { keep: "1" }, onclick: closeModal }, "Close"),
      canEdit() ? h("button", { class: "btn primary", type: "submit" }, "Save")
        : canComplete() && !isDone(card) && !card.archived ? h("button", {
          class: "btn primary", type: "button", data: { keep: "1" },
          onclick: () => { closeModal(); moveCard(card, columns.at(-1).id); },
        }, "Complete task") : null));
  openModal(form);
  renderChecklist();
  // Read only for who may not edit: every control is off, except closing and completing.
  if (!canEdit()) for (const control of form.querySelectorAll("input, select, textarea, button")) control.disabled = control.dataset.keep !== "1";
  loadLog();
  if (isNew) title.focus();
}

function openColumn(column) {
  const index = column ? columns.findIndex((c) => c.id === column.id) : -1;
  const inCol = column ? [...cards.values()].filter((c) => colOf(c) === column.id) : [];
  const name = h("input", { maxLength: 40, required: true, autocomplete: "off", value: column ? column.name : "" });
  const wip = h("input", { type: "number", min: 0, max: 99, step: 1, inputMode: "numeric", value: column ? column.wip : 0 });
  const hint = !column ? "The new column goes before the last one, which still counts as \"done\"."
    : columns.length === 1 ? "The board needs at least one column."
      : inCol.some((c) => !c.archived) ? "Move or delete the tasks in this column to be able to delete it."
        : inCol.length ? "There are archived tasks in this column. Open each one in the List (with \"Show archived\") and delete or move it first."
          : index === columns.length - 1 ? "The last column counts as \"done\"." : "";
  const after = async (result) => {
    if (!result.ok) return;
    closeModal();
    pending = 0;
    await load();
  };
  const moveBtn = (label, direction) => h("button", {
    class: "btn sm", type: "button", disabled: index + direction < 0 || index + direction >= columns.length,
    onclick: async () => after(await send("POST", `/api/columns/${column.id}/move`, { direction })),
  }, label);
  openModal(h("form", {
    class: "modal small", role: "dialog", ariaModal: "true", noValidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      if (!name.value.trim()) return name.focus();
      const body = { name: name.value.trim(), wip: Number(wip.value) || 0 };
      after(column ? await send("PATCH", `/api/columns/${column.id}`, body) : await send("POST", "/api/columns", body));
    },
  },
    h("h2", null, column ? "Edit column" : "New column"),
    field("Column name", name),
    field("Task limit (0 = no limit)", wip),
    column ? h("div", { class: "actions" }, h("span", { class: "lbl", style: { margin: "0" } }, "Position"), moveBtn("← Move", -1), moveBtn("Move →", 1)) : null,
    column ? h("p", { class: "note" }, "Moving a column to the end makes it the \"done\" column.") : null,
    hint ? h("p", { class: "note" }, hint) : null,
    h("div", { class: "actions" },
      column && columns.length > 1 && inCol.length === 0 ? h("button", { class: "btn danger", type: "button", onclick: async () => after(await send("DELETE", `/api/columns/${column.id}`)) }, "Delete column") : null,
      h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancel"),
      h("button", { class: "btn primary", type: "submit" }, "Save"))));
  name.focus();
}

// ---- Users (admins only): read only, people are managed in Chancela ----

function renderUsers() {
  const head = (labels) => h("thead", null, h("tr", null, ...labels.map((t) => h("th", null, h("button", { type: "button", disabled: true }, t)))));
  const list = [...people.values()].sort((a, b) => a.email.localeCompare(b.email));
  const rows = list.map((p) => h("tr", null,
    h("td", { class: "t" }, p.username), h("td", null, p.email),
    h("td", null, ROLE_LABEL[p.role] || p.role),
    h("td", null, h("span", { class: `pill ${p.status === "active" ? "ok" : ""}` }, p.status === "active" ? "Active" : "No access"))));
  fill($("view-users"),
    h("h2", { class: "section-title" }, "Users"),
    h("p", { class: "note", style: { marginTop: "6px" } },
      "The people of this app come from Chancela: that is where a user is created, deactivated or deleted, and where the permissions are ticked. An administrator does everything. The others (employee and visitor) only do what this app's permissions give: tasks.readAll sees the board; tasks.complete also completes tasks and can be put in charge; tasks.editAll also creates, edits, moves, completes, comments, archives and duplicates. This list shows who can be put in charge of a task: administrators and whoever has tasks.complete."),
    chancela && chancela.url ? h("p", { style: { marginTop: "10px" } }, h("a", { class: "btn primary", href: `${chancela.url}/admin/`, target: "_blank", rel: "noopener" }, "Manage in Chancela")) : null,
    chancela && !chancela.listed ? h("p", { class: "note", style: { marginTop: "10px" } },
      "This list shows only who has already opened the board. To see everyone, and to assign tasks to people who have not signed in yet, tick the power “List users” on this app in Chancela.") : null,
    h("div", { class: "list-wrap" }, h("table", null, head(["Name", "E-mail", "Role", "Status"]),
      h("tbody", null, ...(rows.length ? rows : [h("tr", null, h("td", { colSpan: 4, class: "muted" }, "Nobody yet."))])))),
    h("p", { class: "note", style: { marginTop: "8px" } }, "“No access” is someone who has been here and was deactivated, or is no longer an administrator or no longer has tasks.complete in Chancela. They still show on the tasks they are in charge of."));
}

// ---- API: tokens are personal and made in Chancela ----

function renderTokens() {
  fill($("view-api"),
    h("h2", { class: "section-title" }, "API mode"),
    h("p", { class: "note", style: { marginTop: "6px" } },
      `An API token lets another program use this app in your name, with the same permissions you have (${myAccess()}). Tokens are created and revoked in your Chancela profile, under “API tokens”, by picking this app in the list of apps.`),
    chancela && chancela.url ? h("p", { style: { marginTop: "10px" } }, h("a", { class: "btn primary", href: `${chancela.url}/me`, target: "_blank", rel: "noopener" }, "Create a token in Chancela")) : null,
    h("p", { class: "note", style: { marginTop: "10px" } },
      "If this app is not in the list of apps there, ask a Chancela administrator to tick “Allow personal API tokens for this app” on it."),
    h("h2", { class: "section-title" }, "How to use it"),
    h("p", { class: "note", style: { marginTop: "6px" } }, "Send the token (it starts with cht_) in the Authorization header of every call. For example, to read the board:"),
    h("pre", { class: "code" }, `curl -H "Authorization: Bearer YOUR_TOKEN" ${location.origin}/api/board`),
    h("p", { class: "note", style: { marginTop: "8px" } },
      "The routes are the same ones this screen uses. The token stops working when it expires, when you revoke it in Chancela, or when your user is deactivated."));
}

// ---- Events ----

function setView(next) {
  view = VIEWS.includes(next) ? next : "board";
  history.replaceState(null, "", `#${view}`);
  render();
}

function applyTheme() {
  if (prefs.theme) document.documentElement.dataset.theme = prefs.theme;
  else delete document.documentElement.dataset.theme;
  const dark = prefs.theme ? prefs.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  fill($("theme"), icon(dark ? "sun" : "moon", 18));
}

for (const tab of document.querySelectorAll(".tab")) tab.addEventListener("click", () => setView(tab.dataset.view));
addEventListener("hashchange", () => setView(location.hash.slice(1)));
$("theme").addEventListener("click", () => {
  const dark = prefs.theme ? prefs.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  prefs.theme = dark ? "light" : "dark";
  savePrefs();
  applyTheme();
});
$("logout").addEventListener("click", async () => {
  await api("POST", "/api/logout");
  location.assign("/signed-out");
});
$("new-card").addEventListener("click", () => openCard(null));
$("import-all").addEventListener("click", pickImport);
$("search").addEventListener("input", (event) => {
  search = event.target.value.trim().toLowerCase();
  render();
});
$("chips").addEventListener("click", (event) => {
  const chip = event.target.closest(".chip");
  if (!chip) return;
  prefs.prio = chip.dataset.prio;
  savePrefs();
  render();
});
$("due-chips").addEventListener("click", (event) => {
  const chip = event.target.closest(".chip");
  if (!chip) return;
  prefs.due = prefs.due === chip.dataset.due ? "" : chip.dataset.due;
  savePrefs();
  render();
});
for (const [id, key] of [["owner-filter", "owner"], ["topic-filter", "topic"], ["tag-filter", "tag"], ["sort-by", "sort"]]) {
  $(id).addEventListener("change", (event) => {
    prefs[key] = event.target.value;
    savePrefs();
    render();
  });
}
$("clear-filters").addEventListener("click", () => {
  Object.assign(prefs, { prio: "all", due: "", owner: "all", topic: "all", tag: "all" });
  search = $("search").value = "";
  savePrefs();
  render();
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && modal) return closeModal();
  if (event.ctrlKey || event.metaKey || event.altKey || modal) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
  if (event.key === "/") {
    event.preventDefault();
    $("search").focus();
  } else if (event.key.toLowerCase() === "n" && onBoard() && canEdit()) {
    event.preventDefault();
    openCard(null);
  }
});

// Reload on a timer and when the tab comes back, but never under an open dialog or a drag.
setInterval(() => {
  if (!document.hidden && !modal && !dragging && addingIn === null) load();
}, REFRESH);
document.addEventListener("visibilitychange", () => !document.hidden && !modal && load());

applyTheme();
view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "board";
load();
