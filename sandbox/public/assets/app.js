import { fill, $, api, copyText, field, h, icon, problem, toast } from "./ui.js";

// The board: Quadro (kanban), Lista (table), Painel (dashboard), for admins Usuários,
// and API (how to use a token). People and tokens are managed in Chancela. Data lives
// on the server; this page reloads it every few seconds.

const PRIOS = { alta: "Alta", media: "Média", baixa: "Baixa" };
const PRANK = { alta: 0, media: 1, baixa: 2 };
const PREF_KEY = "moljud-control-prefs";
const REFRESH = 15000;
const VIEWS = ["quadro", "lista", "painel", "usuarios", "api"];
const STATUS = { loading: "Conectando…", ok: "Salvo no servidor", saving: "Salvando…", slow: "Sem resposta, dados podem estar desatualizados" };

let me = null;
let columns = [];
let cards = new Map();
let people = new Map();
let chancela = null; // { url, listed }: where people and API tokens are managed
let view = "quadro";
let search = "";
let showArchived = false;
let modal = null; // { el, close }
let addingIn = null; // column id with the inline "new task" form open
const prefs = { prio: "all", due: "", owner: "all", tema: "all", tag: "all", sort: "manual", listSort: { key: "due", dir: 1 }, theme: "" };

try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || "{}"));
} catch { /* preferences are optional */ }
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch { /* preferences are optional */ }
}

// What the person may do follows `role` and the flags of this app in Chancela, as the
// server reports in `me.can`: an administrador does everything; tasks.editAll creates,
// edits, moves, completes, comments, archives and duplicates; tasks.complete completes;
// tasks.readAll only sees. The server enforces it: this only hides what is not allowed.
const isAdmin = () => !!(me && me.can && me.can.admin);
const canEdit = () => !!(me && me.can && me.can.edit);
const canComplete = () => !!(me && me.can && me.can.complete);
/** For the list of who can be put in charge: "admin" is an administrador, "basic" someone with tasks.complete. */
const ROLE_LABEL = { admin: "Administrador", basic: "Pode concluir" };
const myAccess = () => isAdmin() ? "administrador" : canEdit() ? "edita tarefas" : canComplete() ? "conclui tarefas" : "somente leitura";
const onBoard = () => view !== "usuarios" && view !== "api";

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
const brDate = (due) => due.split("-").reverse().join("/");
function dueInfo(card) {
  if (!card.due) return null;
  const [y, m, d] = card.due.split("-").map(Number);
  const now = new Date();
  const diff = Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const label = diff === 0 ? "hoje" : diff === 1 ? "amanhã" : new Date(y, m - 1, d).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }).replace(".", "");
  return { label, late: diff < 0 && !isDone(card) };
}
function relTime(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  if (minutes < 1440) return `há ${Math.floor(minutes / 60)} h`;
  return new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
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
  if (prefs.tema !== "all" && (card.tema.toLowerCase() || "__none") !== prefs.tema) return false;
  if (prefs.tag !== "all" && (card.tag.toLowerCase() || "__none") !== prefs.tag) return false;
  if (search) {
    const hay = [card.title, card.desc, card.tema, card.tag, ownerName(card), ...card.checklist.map((i) => i.text)].join("\n").toLowerCase();
    if (!hay.includes(search)) return false;
  }
  return true;
}
const filtering = () => prefs.prio !== "all" || !!prefs.due || prefs.owner !== "all" || prefs.tema !== "all" || prefs.tag !== "all" || !!search;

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
  if (!result.ok && result.status !== 409) toast(result.status === 0 ? "Não foi possível salvar. Tente de novo." : problem(result));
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
  document.querySelector('.tab[data-view="usuarios"]').hidden = !isAdmin();
  if (view === "usuarios" && !isAdmin()) view = "quadro";
  for (const tab of document.querySelectorAll(".tab")) tab.setAttribute("aria-selected", String(tab.dataset.view === view));
  for (const name of VIEWS) $(`view-${name}`).hidden = name !== view;
  $("board-tools").hidden = !onBoard();
  $("new-card").hidden = !onBoard() || !canEdit();
  $("sort-by").hidden = view !== "quadro";
  $("import-all").hidden = !isAdmin();
  renderFilters();
  renderStats();
  if (view === "quadro") renderBoard();
  else if (view === "lista") renderList();
  else if (view === "painel") renderDash();
  else if (view === "usuarios") renderUsers();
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
  prefs.owner = fillSelect($("owner-filter"), "Todos os responsáveis", "Sem responsável", owners, prefs.owner);
  prefs.tema = fillSelect($("tema-filter"), "Todos os temas", "Sem tema", distinct("tema"), prefs.tema);
  prefs.tag = fillSelect($("tag-filter"), "Todas as etiquetas", "Sem etiqueta", distinct("tag"), prefs.tag);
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
    part(list.length, list.length === 1 ? "tarefa ativa" : "tarefas ativas"), part(doing, "em andamento"),
    part(late, late === 1 ? "atrasada" : "atrasadas", late > 0 ? "late" : ""), part(soon, soon === 1 ? "vence em 7 dias" : "vencem em 7 dias"), part(`${pct}%`, "concluído"));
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

// ---- Quadro ----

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
    h("div", { class: "card-top" }, prioPill(card), card.tema ? h("span", { class: "tema" }, card.tema) : null, card.tag ? h("span", { class: "tag" }, card.tag) : null),
    h("h3", { class: "card-title" }, card.title || "Sem título"),
    card.desc ? h("p", { class: "card-desc" }, card.desc) : null,
    mini,
    h("div", { class: "card-foot" },
      due ? h("span", { class: `meta${due.late ? " late" : ""}` }, icon("cal", 13), `${due.late ? "Atrasada · " : ""}${due.label}`) : null,
      total ? h("span", { class: `meta${done === total ? " ok" : ""}` }, icon("check", 13), `${done}/${total}`) : null,
      card.comments ? h("span", { class: "meta" }, icon("chat", 13), card.comments) : null,
      avatar(card),
      canEdit() ? h("span", { class: "moves" },
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Mover para a coluna anterior", disabled: index === 0, onclick: move(-1) }, icon("left")),
        h("button", { class: "icon-btn", type: "button", ariaLabel: "Mover para a próxima coluna", disabled: index === columns.length - 1, onclick: move(1) }, icon("right")))
        : canComplete() && !isDone(card) ? h("span", { class: "moves" },
          h("button", { class: "icon-btn", type: "button", title: "Concluir tarefa", ariaLabel: "Concluir tarefa", onclick: (event) => { event.stopPropagation(); moveCard(card, columns.at(-1).id); } }, icon("check")))
          : null));
}

function colEl(column, isLast) {
  const all = active().filter((c) => colOf(c) === column.id);
  const shown = all.filter(matches).sort(boardOrder);
  const over = column.wip > 0 && all.length > column.wip;
  const body = h("div", { class: "col-body", data: { col: column.id } }, ...shown.map(cardEl));
  if (shown.length === 0) body.append(h("p", { class: "empty" }, filtering() ? "Nenhuma tarefa neste filtro." : "Nenhuma tarefa aqui."));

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
    const input = h("input", { placeholder: "Título da tarefa", maxLength: 140, ariaLabel: "Título da nova tarefa" });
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
    }, input, h("div", { class: "add-actions" }, h("button", { class: "btn primary sm", type: "submit" }, "Adicionar"), h("button", { class: "btn ghost sm", type: "button", onclick: cancel }, "Cancelar")));
    setTimeout(() => input.focus());
  } else {
    footer = h("button", {
      class: "add-task", type: "button",
      onclick: () => {
        addingIn = column.id;
        renderBoard();
      },
    }, icon("plus", 14), "Adicionar tarefa");
  }

  return h("section", { class: `col${over ? " over-wip" : ""}`, ariaLabel: column.name },
    h("div", { class: "col-head" },
      h("h2", { class: "col-name" }, column.name),
      h("span", { class: `count${over ? " warn" : ""}` }, column.wip > 0 ? `${all.length}/${column.wip}` : all.length),
      h("span", { class: "grow" }),
      isLast && canEdit() ? h("button", { class: "icon-btn", type: "button", title: "Arquivar concluídas", ariaLabel: "Arquivar concluídas", onclick: archiveDone }, icon("archive")) : null,
      isAdmin() ? h("button", { class: "icon-btn", type: "button", title: "Editar coluna", ariaLabel: `Editar coluna ${column.name}`, onclick: () => openColumn(column) }, icon("edit")) : null),
    body, footer);
}

function renderBoard() {
  const scroll = $("view-quadro").scrollLeft;
  fill($("view-quadro"), 
    ...columns.map((c, i) => colEl(c, i === columns.length - 1)),
    isAdmin() ? h("button", { class: "add-col", type: "button", onclick: () => openColumn(null) }, icon("plus", 14), "Nova coluna") : null);
  $("view-quadro").scrollLeft = scroll;
}

function wipWarn(colId) {
  const column = columns.find((c) => c.id === colId);
  const count = active().filter((c) => colOf(c) === colId).length;
  if (column && column.wip > 0 && count > column.wip) toast(`"${column.name}" passou do limite de ${column.wip} tarefas (${count}).`);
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
  toast(count === 0 ? "Nenhuma tarefa concluída para arquivar." : `${count} ${count === 1 ? "tarefa arquivada" : "tarefas arquivadas"}. Veja na Lista.`);
  pending = 0;
  load();
}

// ---- Lista ----

const LIST_COLS = [["title", "Tarefa"], ["col", "Coluna"], ["prio", "Prioridade"], ["owner", "Responsável"], ["due", "Prazo"], ["tema", "Tema"], ["tag", "Etiqueta"], ["check", "Checklist"], ["updated", "Atualizada"]];

function listRows() {
  const { key, dir } = prefs.listSort;
  const textKey = (value) => value.toLowerCase() || "￿";
  const value = (c) => ({
    title: textKey(c.title), col: columns.findIndex((x) => x.id === colOf(c)), prio: PRANK[c.prio], owner: textKey(ownerName(c)), due: c.due || "9999",
    tema: textKey(c.tema), tag: textKey(c.tag), check: c.checklist.length ? checkDone(c) / c.checklist.length : -1, updated: c.updatedAt,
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
    h("td", { class: "t" }, c.title || "Sem título", c.archived ? h("span", { class: "pill", style: { marginLeft: "8px" } }, "Arquivada") : null),
    h("td", null, colName(colOf(c))),
    h("td", null, prioPill(c)),
    h("td", null, ownerName(c) || "—"),
    h("td", { class: "mono" }, c.due ? h("span", { class: isLate(c) ? "late" : "" }, `${brDate(c.due)}${isLate(c) ? " · atrasada" : ""}`) : "—"),
    h("td", null, c.tema || "—"),
    h("td", null, c.tag || "—"),
    h("td", { class: "mono" }, c.checklist.length ? `${checkDone(c)}/${c.checklist.length}` : "—"),
    h("td", { class: "mono" }, relTime(c.updatedAt))));
  fill($("view-lista"), 
    h("div", { class: "list-bar" },
      h("span", { class: "note" }, `${rows.length} ${rows.length === 1 ? "tarefa" : "tarefas"}${filtering() ? " no filtro" : ""}`),
      h("span", { class: "grow" }),
      h("label", { class: "note", style: { display: "inline-flex", gap: "6px", alignItems: "center" } }, toggle, `Mostrar arquivadas (${archivedCount})`),
      h("button", { class: "btn sm", type: "button", onclick: copyTable }, icon("copy", 14), "Copiar para planilha")),
    h("div", { class: "list-wrap" }, h("table", null, h("thead", null, h("tr", null, ...head)),
      h("tbody", null, ...(body.length ? body : [h("tr", null, h("td", { colSpan: LIST_COLS.length, class: "muted" }, "Nenhuma tarefa para mostrar."))])))));
}

async function copyTable() {
  const flat = (value) => String(value || "").replace(/[\t\r\n]+/g, " ");
  const lines = [["Tarefa", "Coluna", "Prioridade", "Responsável", "E-mail", "Prazo", "Tema", "Etiqueta", "Checklist", "Arquivada", "Descrição"].join("\t")];
  for (const c of listRows()) {
    const list = ownersOf(c);
    lines.push([c.title, colName(colOf(c)), PRIOS[c.prio], list.map((p) => p.username).join(", "), list.map((p) => p.email).join(", "), c.due ? brDate(c.due) : "", c.tema, c.tag,
      c.checklist.length ? `${checkDone(c)}/${c.checklist.length}` : "", c.archived ? "Sim" : "", c.desc].map(flat).join("\t"));
  }
  const text = lines.join("\n");
  if (await copyText(text)) toast("Tabela copiada. Cole na planilha.");
  else openCopy(text);
}

// ---- Importar ----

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
    if (!list || list.length === 0) return toast("Este arquivo não é uma exportação do quadro, ou não tem tarefas.");
    const go = h("button", { class: "btn primary", type: "button" }, "Importar");
    go.addEventListener("click", async () => {
      go.disabled = true;
      const result = await send("POST", "/api/import", { cards: list });
      if (!result.ok) return (go.disabled = false);
      closeModal();
      const { imported, ownersDropped } = result.data;
      toast(`${imported} ${imported === 1 ? "tarefa importada" : "tarefas importadas"}.${ownersDropped ? ` ${ownersDropped} ficaram sem algum responsável, que não tem acesso ao quadro.` : ""}`);
      pending = 0;
      load();
    });
    openModal(h("div", { class: "modal small", role: "dialog", ariaModal: "true" },
      h("h2", null, "Importar tarefas"),
      h("p", { class: "note" }, `O arquivo "${file.name}" tem ${list.length} ${list.length === 1 ? "tarefa" : "tarefas"}. Elas serão adicionadas como tarefas novas: nada do que já está no quadro é alterado ou apagado. Importar o mesmo arquivo duas vezes duplica as tarefas.`),
      h("p", { class: "note" }, "Cada tarefa vai para a coluna de mesmo nome; se ela não existir aqui, vai para a primeira coluna."),
      h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancelar"), go)));
  });
  input.click();
}

// ---- Painel ----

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
    return { name: c.wip > 0 ? `${c.name} (lim. ${c.wip})` : c.name, late: inCol.filter(isLate).length, total: inCol.length, wip: c.wip };
  });
  const colScale = Math.max(1, ...perCol.map((c) => Math.max(c.total, c.wip)));

  const byOwner = new Map();
  for (const c of open) {
    // A task with several people in charge counts once for each of them.
    const keys = ownersOf(c).map((p) => p.id);
    for (const key of keys.length ? keys : [""]) {
      const entry = byOwner.get(key) || { name: key ? people.get(key).username : "Sem responsável", total: 0, late: 0 };
      entry.total++;
      if (isLate(c)) entry.late++;
      byOwner.set(key, entry);
    }
  }
  const owners = [...byOwner.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const ownerScale = Math.max(1, ...owners.map((o) => o.total));

  const upcoming = open.filter((c) => c.due).sort((a, b) => a.due.localeCompare(b.due) || PRANK[a.prio] - PRANK[b.prio]).slice(0, 10);
  const prioScale = Math.max(1, ...Object.keys(PRIOS).map((p) => open.filter((c) => c.prio === p).length));

  fill($("view-painel"), 
    filtering() ? h("p", { class: "muted", style: { marginTop: "14px" } }, "O painel está mostrando só as tarefas do filtro atual.") : null,
    h("div", { class: "dash" },
      h("div", { class: "kpis" },
        kpi("Em aberto", open.length, `${pct(list.length - open.length, list.length)}% do total concluído`),
        kpi("Atrasadas", late.length, `${pct(late.length, open.length)}% das abertas`, late.length > 0),
        kpi("Vencem em 7 dias", soon.length, "sem contar as atrasadas"),
        kpi("Concluídas na semana", doneWeek, "últimos 7 dias, inclui arquivadas"),
        kpi("Sem responsável", open.filter((c) => !ownerName(c)).length, "tarefas abertas")),
      h("section", { class: "panel" }, h("h3", null, "Por coluna"), legend(["No prazo", "var(--ink-3)"], ["Atrasadas", "var(--late)"]),
        ...perCol.map((c) => bar(c.name, [[c.total - c.late, "var(--ink-3)"], [c.late, "var(--late)"]], c.total, colScale))),
      h("section", { class: "panel" }, h("h3", null, "Por responsável (abertas)"), legend(["No prazo", "var(--accent)"], ["Atrasadas", "var(--late)"]),
        ...(owners.length ? owners.slice(0, 10).map((o) => bar(o.name, [[o.total - o.late, "var(--accent)"], [o.late, "var(--late)"]], o.total, ownerScale)) : [h("p", { class: "muted" }, "Nenhuma tarefa aberta.")]),
        owners.length > 10 ? h("p", { class: "muted" }, `+ ${owners.length - 10} responsáveis`) : null),
      h("section", { class: "panel" }, h("h3", null, "Próximos prazos"),
        upcoming.length ? h("ul", { class: "up" }, ...upcoming.map((c) => h("li", { tabIndex: 0, onclick: () => openCard(c.id), onkeydown: (event) => event.key === "Enter" && openCard(c.id) },
          h("span", { class: `d${isLate(c) ? " late" : ""}` }, isLate(c) ? `${brDate(c.due).slice(0, 5)} !` : dueInfo(c).label),
          h("span", { class: "ti" }, c.title), prioPill(c), ownersOf(c).length ? h("i", { class: "av", title: ownerName(c) }, initials(ownersOf(c)[0].username)) : null)))
          : h("p", { class: "muted" }, "Nenhuma tarefa aberta com prazo.")),
      h("section", { class: "panel" }, h("h3", null, "Abertas por prioridade"),
        ...[["alta", "var(--accent)"], ["media", "var(--mid)"], ["baixa", "var(--ink-3)"]].map(([p, color]) => {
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
    h("h2", null, "Copiar"), h("p", { class: "note" }, "Selecione o texto abaixo e copie (Ctrl+C ou ⌘C)."), box,
    h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", type: "button", onclick: closeModal }, "Fechar"))));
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
  prio.value = card ? card.prio : "media";
  // People in charge: tick as many as needed. A deactivated person already on the task stays listed.
  const chosen = new Set(card ? card.ownerIds || [] : []);
  const selectable = [...people.values()].filter((p) => p.status === "active" || chosen.has(p.id));
  const owner = h("div", { class: "owners", role: "group", ariaLabel: "Responsáveis" },
    ...(selectable.length ? selectable.map((p) => h("label", { class: "owner-opt" },
      h("input", { type: "checkbox", value: p.id, checked: chosen.has(p.id) }),
      `${p.username}${p.status !== "active" ? " (desativado)" : ""}`)) : [h("span", { class: "note" }, "Nenhum usuário ativo.")]));
  const ownerIds = () => [...owner.querySelectorAll("input:checked")].map((box) => box.value);
  const all = [...cards.values()];
  const options = (key) => [...new Set(all.map((c) => c[key]).filter(Boolean))].sort().map((v) => h("option", { value: v }));
  const tema = h("input", { maxLength: 30, placeholder: "Ex.: Produto", autocomplete: "off", value: card ? card.tema : "" });
  tema.setAttribute("list", "temas-dl");
  const tag = h("input", { maxLength: 24, placeholder: "Ex.: Plataforma", autocomplete: "off", value: card ? card.tag : "" });
  tag.setAttribute("list", "tags-dl");
  const due = h("input", { type: "date", value: card ? card.due : "" });

  // Checklist
  const clCount = h("span", { class: "meta" });
  const clBar = h("div", { class: "mini", hidden: true }, h("i"));
  const clList = h("ul", { class: "cl" });
  const clNew = h("input", { maxLength: 140, placeholder: "Adicionar item", ariaLabel: "Novo item do checklist", autocomplete: "off" });
  function renderChecklist() {
    const done = checklist.filter((i) => i.done).length;
    clCount.textContent = checklist.length ? `${done}/${checklist.length}` : "";
    clBar.hidden = checklist.length === 0;
    clBar.firstChild.style.width = checklist.length ? `${Math.round((done / checklist.length) * 100)}%` : "0";
    fill(clList, ...checklist.map((item) => h("li", { class: item.done ? "dn" : "" },
      h("input", { type: "checkbox", checked: item.done, ariaLabel: item.text, onchange: (event) => { item.done = event.target.checked; renderChecklist(); } }),
      h("span", { class: "txt" }, item.text),
      h("button", { class: "icon-btn", type: "button", ariaLabel: `Remover ${item.text}`, onclick: () => { checklist = checklist.filter((i) => i !== item); renderChecklist(); } }, icon("x", 14)))));
    renderReminder();
  }
  function addItem() {
    const text = clNew.value.trim();
    if (!text) return;
    if (checklist.length >= 50) return toast("Limite de 50 itens no checklist.");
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
  const cmText = h("textarea", { rows: 2, maxLength: 1000, placeholder: "Escreva um comentário", ariaLabel: "Comentário" });
  async function loadLog() {
    if (isNew) return fill(logList, h("li", { class: "a" }, "O histórico começa quando a tarefa é salva."));
    const result = await api("GET", `/api/cards/${card.id}/log`);
    if (!result.ok) return;
    const items = result.data.log;
    fill(logList, ...(items.length ? items.map((e) => h("li", null,
      h("span", { class: "by" }, e.by || "Alguém"), e.k === "a" ? h("span", { class: "a" }, ` ${e.m}`) : null, h("span", { class: "when" }, relTime(e.t)),
      e.k === "c" ? h("div", { class: "c" }, e.m) : null)) : [h("li", { class: "a" }, "Sem registros ainda.")]));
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
  const remMail = h("a", { class: "btn primary sm", hidden: true }, "Abrir e-mail");
  function reminder() {
    const chosenPeople = ownerIds().map((id) => people.get(id)).filter(Boolean);
    const pendingItems = checklist.filter((i) => !i.done).map((i) => `- ${i.text}`);
    const lines = [`Olá${chosenPeople.length ? `, ${chosenPeople.map((p) => p.username).join(", ")}` : ""}!`, "", `Lembrete da tarefa "${title.value.trim() || "Sem título"}".`,
      `Prazo: ${due.value ? brDate(due.value) : "sem prazo definido"}`, `Prioridade: ${PRIOS[prio.value]}`, `Situação: ${colName(col.value)}`];
    if (pendingItems.length) lines.push("", "Itens pendentes:", ...pendingItems);
    if (desc.value.trim()) lines.push("", `Detalhes: ${desc.value.trim()}`);
    lines.push("", "Lembrete criado no MOLJUD CONTROL.");
    return { to: chosenPeople.map((p) => p.email).join(","), subject: `Lembrete: ${title.value.trim() || "Sem título"}`, body: lines.join("\r\n") };
  }
  function renderReminder() {
    const { to, subject, body } = reminder();
    remTo.textContent = to ? `Para: ${to.split(",").join(", ")}` : "Escolha um responsável para preparar o envio.";
    remMail.hidden = !to;
    if (to) remMail.href = `mailto:${to.split(",").map(encodeURIComponent).join(",")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  for (const el of [title, desc, col, prio, owner, due]) el.addEventListener("input", renderReminder);

  const error = h("p", { class: "err", role: "alert", hidden: true });
  const del = h("button", { class: "btn danger", type: "button" }, "Excluir");
  let delArmed = false;
  del.addEventListener("click", async () => {
    if (!delArmed) {
      delArmed = true;
      del.textContent = "Confirmar exclusão";
      setTimeout(() => { delArmed = false; del.textContent = "Excluir"; }, 3000);
      return;
    }
    const result = await send("DELETE", `/api/cards/${card.id}`);
    if (!result.ok && result.status !== 404) return;
    cards.delete(card.id);
    closeModal();
    render();
    toast("Tarefa excluída.");
  });

  const form = h("form", {
    class: "modal", role: "dialog", ariaModal: "true", noValidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      if (!canEdit()) return;
      if (!title.value.trim()) {
        toast("Dê um título à tarefa.");
        return title.focus();
      }
      addItem(); // text left in the "new item" box is saved too
      const body = { title: title.value.trim(), desc: desc.value.trim(), col: col.value, prio: prio.value, ownerIds: ownerIds(), tema: tema.value.trim(), tag: tag.value.trim(), due: due.value, checklist };
      const result = isNew ? await send("POST", "/api/cards", body) : await send("PATCH", `/api/cards/${card.id}`, { ...body, version: card.version });
      if (result.status === 409 && result.data && result.data.card) {
        cards.set(card.id, result.data.card);
        render();
        openCard(card.id);
        return toast("Outra pessoa alterou esta tarefa. Abri a versão atual: refaça sua alteração.");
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
    h("h2", null, isNew ? "Nova tarefa" : canEdit() ? "Editar tarefa" : "Tarefa"),
    canEdit() ? null : h("p", { class: "note" }, canComplete() ? "O seu perfil vê as tarefas e pode concluí-las, mas não editá-las." : "O seu perfil só visualiza as tarefas."),
    field("Título", title),
    field("Descrição", desc),
    h("div", { class: "row2" }, field("Coluna", col), field("Prioridade", prio)),
    h("div", { class: "row2" }, field("Responsáveis", owner), field("Prazo", due)),
    h("div", { class: "row2" }, field("Tema", tema), field("Etiqueta", tag)),
    h("datalist", { id: "temas-dl" }, ...options("tema")), h("datalist", { id: "tags-dl" }, ...options("tag")),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "Checklist ", clCount), clBar, clList,
      h("div", { class: "inline" }, clNew, h("button", { class: "btn sm", type: "button", onclick: addItem }, "Adicionar"))),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "Comentários e histórico"),
      isNew ? h("p", { class: "note" }, "Salve a tarefa para comentar.")
        : !canEdit() ? null : h("div", null, cmText, h("div", { class: "actions", style: { marginTop: "8px" } }, h("span", { class: "grow" }), h("button", { class: "btn sm", type: "button", onclick: addComment }, "Comentar"))),
      logList),
    h("div", { class: "box" }, h("div", { class: "box-title" }, "Lembrete por e-mail"), remTo,
      h("div", { class: "actions" }, remMail,
        h("button", { class: "btn sm", type: "button", onclick: async () => { const r = reminder(); if (await copyText(`${r.subject}\r\n\r\n${r.body}`)) toast("Lembrete copiado."); else openCopy(`${r.subject}\n\n${r.body.replace(/\r/g, "")}`); } }, "Copiar lembrete")),
      h("p", { class: "note" }, "O quadro não envia e-mails sozinho. O botão abre o seu aplicativo de e-mail com a mensagem pronta; se nada abrir, copie o lembrete e cole no e-mail.")),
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
          toast(result.data.card.archived ? 'Tarefa arquivada. Veja na Lista com "Mostrar arquivadas".' : "Tarefa de volta ao quadro.");
        },
      }, card.archived ? "Desarquivar" : "Arquivar") : null,
      !isNew && canEdit() ? h("button", {
        class: "btn ghost sm", type: "button",
        onclick: async () => {
          const result = await send("POST", `/api/cards/${card.id}/duplicate`);
          if (!result.ok) return;
          putCard(result.data.card);
          openCard(result.data.card.id);
        },
      }, "Duplicar") : null,
      h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", data: { keep: "1" }, onclick: closeModal }, "Fechar"),
      canEdit() ? h("button", { class: "btn primary", type: "submit" }, "Salvar")
        : canComplete() && !isDone(card) && !card.archived ? h("button", {
          class: "btn primary", type: "button", data: { keep: "1" },
          onclick: () => { closeModal(); moveCard(card, columns.at(-1).id); },
        }, "Concluir tarefa") : null));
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
  const hint = !column ? "A nova coluna entra antes da última, que continua contando como \"concluído\"."
    : columns.length === 1 ? "O quadro precisa de pelo menos uma coluna."
      : inCol.some((c) => !c.archived) ? "Mova ou exclua as tarefas desta coluna para poder excluí-la."
        : inCol.length ? "Há tarefas arquivadas nesta coluna. Abra cada uma na Lista (com \"Mostrar arquivadas\") e exclua ou mova antes."
          : index === columns.length - 1 ? "A última coluna conta como \"concluído\"." : "";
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
    h("h2", null, column ? "Editar coluna" : "Nova coluna"),
    field("Nome da coluna", name),
    field("Limite de tarefas (0 = sem limite)", wip),
    column ? h("div", { class: "actions" }, h("span", { class: "lbl", style: { margin: "0" } }, "Posição"), moveBtn("← Mover", -1), moveBtn("Mover →", 1)) : null,
    column ? h("p", { class: "note" }, "Mover uma coluna para o fim faz dela a coluna de \"concluído\".") : null,
    hint ? h("p", { class: "note" }, hint) : null,
    h("div", { class: "actions" },
      column && columns.length > 1 && inCol.length === 0 ? h("button", { class: "btn danger", type: "button", onclick: async () => after(await send("DELETE", `/api/columns/${column.id}`)) }, "Excluir coluna") : null,
      h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", onclick: closeModal }, "Cancelar"),
      h("button", { class: "btn primary", type: "submit" }, "Salvar"))));
  name.focus();
}

// ---- Usuários (admins only): read only, people are managed in Chancela ----

function renderUsers() {
  const head = (labels) => h("thead", null, h("tr", null, ...labels.map((t) => h("th", null, h("button", { type: "button", disabled: true }, t)))));
  const list = [...people.values()].sort((a, b) => a.email.localeCompare(b.email));
  const rows = list.map((p) => h("tr", null,
    h("td", { class: "t" }, p.username), h("td", null, p.email),
    h("td", null, ROLE_LABEL[p.role] || p.role),
    h("td", null, h("span", { class: `pill ${p.status === "active" ? "ok" : ""}` }, p.status === "active" ? "Ativo" : "Sem acesso"))));
  fill($("view-usuarios"),
    h("h2", { class: "section-title" }, "Usuários"),
    h("p", { class: "note", style: { marginTop: "6px" } },
      "As pessoas deste sistema vêm do Chancela: é lá que se cria, desativa ou exclui um usuário e se marcam as permissões. Administrador faz tudo. Os demais (funcionario e visitante) fazem só o que as permissões deste sistema dão: tasks.readAll vê o quadro; tasks.complete também conclui tarefas e pode ser responsável; tasks.editAll também cria, edita, move, conclui, comenta, arquiva e duplica. Esta lista mostra quem pode ser responsável por uma tarefa: administradores e quem tem tasks.complete."),
    chancela && chancela.url ? h("p", { style: { marginTop: "10px" } }, h("a", { class: "btn primary", href: `${chancela.url}/admin/`, target: "_blank", rel: "noopener" }, "Gerenciar no Chancela")) : null,
    chancela && !chancela.listed ? h("p", { class: "note", style: { marginTop: "10px" } },
      "Esta lista mostra só quem já abriu o quadro. Para ver todos e poder atribuir tarefas a quem ainda não entrou, marque o poder “Listar usuários” no app deste sistema dentro do Chancela.") : null,
    h("div", { class: "list-wrap" }, h("table", null, head(["Nome", "E-mail", "Papel", "Situação"]),
      h("tbody", null, ...(rows.length ? rows : [h("tr", null, h("td", { colSpan: 4, class: "muted" }, "Ninguém ainda."))])))),
    h("p", { class: "note", style: { marginTop: "8px" } }, "“Sem acesso” é alguém que já esteve aqui e foi desativado, ou deixou de ser administrador ou de ter tasks.complete no Chancela. Continua aparecendo nas tarefas em que é responsável."));
}

// ---- API: tokens are personal and made in Chancela ----

function renderTokens() {
  fill($("view-api"),
    h("h2", { class: "section-title" }, "Modo API"),
    h("p", { class: "note", style: { marginTop: "6px" } },
      `Um token de API permite que outro programa use o sistema em seu nome, com as mesmas permissões que você tem (${myAccess()}). Os tokens são criados e revogados no seu perfil do Chancela, em “Tokens de API”, escolhendo este sistema na lista de apps.`),
    chancela && chancela.url ? h("p", { style: { marginTop: "10px" } }, h("a", { class: "btn primary", href: `${chancela.url}/me`, target: "_blank", rel: "noopener" }, "Criar token no Chancela")) : null,
    h("p", { class: "note", style: { marginTop: "10px" } },
      "Se este sistema não aparecer na lista de apps de lá, peça a um administrador do Chancela para marcar “Permitir tokens de API pessoais” no app."),
    h("h2", { class: "section-title" }, "Como usar"),
    h("p", { class: "note", style: { marginTop: "6px" } }, "Envie o token (começa com cht_) no cabeçalho Authorization de cada chamada. Exemplo, para ler o quadro:"),
    h("pre", { class: "code" }, `curl -H "Authorization: Bearer SEU_TOKEN" ${location.origin}/api/board`),
    h("p", { class: "note", style: { marginTop: "8px" } },
      "As rotas são as mesmas que esta tela usa. O token para de funcionar quando vence, quando você o revoga no Chancela ou quando o seu usuário é desativado."));
}

// ---- Events ----

function setView(next) {
  view = VIEWS.includes(next) ? next : "quadro";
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
  location.assign("/saiu");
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
for (const [id, key] of [["owner-filter", "owner"], ["tema-filter", "tema"], ["tag-filter", "tag"], ["sort-by", "sort"]]) {
  $(id).addEventListener("change", (event) => {
    prefs[key] = event.target.value;
    savePrefs();
    render();
  });
}
$("clear-filters").addEventListener("click", () => {
  Object.assign(prefs, { prio: "all", due: "", owner: "all", tema: "all", tag: "all" });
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
view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "quadro";
load();
