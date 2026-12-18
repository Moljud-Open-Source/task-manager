import type { Database, Databases } from "../deps/databases.ts";

/** One database for the whole app: strongly consistent, and `batch` is atomic. */
export function openDb(databases: Databases): Database {
  return databases.open("app", [
    `CREATE TABLE setup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      root_hash TEXT NOT NULL,
      mfa_secret TEXT,
      mfa_confirmed INTEGER NOT NULL DEFAULT 0,
      view_count INTEGER NOT NULL DEFAULT 0,
      mfa_failures INTEGER NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      last_step INTEGER NOT NULL DEFAULT 0
    )`,
    // Admins and basic users share one table, so a login name can never collide between them.
    `CREATE TABLE users (
      id TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('admin', 'basic')),
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'disabled')),
      prev_status TEXT,
      pass_hash TEXT,
      sessions_valid_after INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      disabled_at INTEGER
    )`,
    // At most one pending link per user. A used or revoked link is deleted.
    `CREATE TABLE links (
      user_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('invite', 'recovery')),
      expires_at INTEGER NOT NULL
    )`,
    `CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`,
    "CREATE INDEX sessions_user ON sessions (user_id)",
    "CREATE TABLE login_attempts (key TEXT NOT NULL, at INTEGER NOT NULL)",
    "CREATE INDEX login_attempts_key ON login_attempts (key, at)",
    // Append-only: no route edits or deletes it.
    `CREATE TABLE audit_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      occurred_at INTEGER NOT NULL,
      event TEXT NOT NULL,
      admin_id TEXT,
      ip TEXT,
      user_agent TEXT,
      details TEXT NOT NULL DEFAULT '{}'
    )`,
    "CREATE INDEX audit_event ON audit_log (event, seq)",
    "CREATE TABLE columns (id TEXT PRIMARY KEY, name TEXT NOT NULL, wip INTEGER NOT NULL DEFAULT 0, pos REAL NOT NULL)",
    `INSERT INTO columns (id, name, wip, pos) VALUES
      ('todo', 'A fazer', 0, 1000), ('doing', 'Em andamento', 0, 2000),
      ('review', 'Em revisão', 0, 3000), ('done', 'Concluído', 0, 4000)`,
    `CREATE TABLE cards (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      descr TEXT NOT NULL DEFAULT '',
      col TEXT NOT NULL,
      pos REAL NOT NULL,
      prio TEXT NOT NULL DEFAULT 'media',
      due TEXT NOT NULL DEFAULT '',
      tema TEXT NOT NULL DEFAULT '',
      tag TEXT NOT NULL DEFAULT '',
      owner_id TEXT,
      checklist TEXT NOT NULL DEFAULT '[]',
      archived INTEGER NOT NULL DEFAULT 0,
      done_at INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    "CREATE INDEX cards_col ON cards (col)",
    // Comments ('c') and automatic history ('a'). Rows outlive a deleted card, as its record.
    `CREATE TABLE card_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL,
      at INTEGER NOT NULL,
      by TEXT,
      kind TEXT NOT NULL,
      msg TEXT NOT NULL
    )`,
    "CREATE INDEX card_log_card ON card_log (card_id, seq)",
    // API tokens, one row each. Only the hash is kept: the token itself is shown once, when created.
    `CREATE TABLE api_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      last_used_at INTEGER
    )`,
    "CREATE INDEX api_tokens_user ON api_tokens (user_id)",
    // A task can have several people in charge: a JSON list of user ids. owner_id keeps the first one.
    "ALTER TABLE cards ADD COLUMN owners TEXT NOT NULL DEFAULT '[]'",
    "UPDATE cards SET owners = '[\"' || owner_id || '\"]' WHERE owner_id IS NOT NULL",
    // Setup standard 2.0: several roots, each with a username, a personal password and MFA.
    // Roots are not app users: they live in their own tables and only exist in /setup.
    `CREATE TABLE roots (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'disabled')),
      prev_status TEXT,
      pass_hash TEXT,
      pass_salt TEXT,
      mfa_secret TEXT,
      mfa_failures INTEGER NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      last_step INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      disabled_at INTEGER
    )`,
    // At most one pending link per root. It carries the MFA secret being set up through it.
    `CREATE TABLE root_links (
      root_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('invite', 'recovery')),
      expires_at INTEGER NOT NULL,
      mfa_secret TEXT,
      view_count INTEGER NOT NULL DEFAULT 0
    )`,
    // Who did it (actor) and which root it was done to. The actor's name is kept as text
    // because a reset deletes the roots but never the log.
    "ALTER TABLE audit_log ADD COLUMN root_id TEXT",
    "ALTER TABLE audit_log ADD COLUMN actor_id TEXT",
    "ALTER TABLE audit_log ADD COLUMN actor_username TEXT",
    // setup_state now keeps only the root password hash in use and the MFA secret of the
    // first registration. The single root's MFA of standard 1.x is dropped: whoever has
    // the root password registers as the first root.
    "UPDATE setup_state SET mfa_secret = NULL, view_count = 0",
    "ALTER TABLE setup_state DROP COLUMN mfa_confirmed",
    "ALTER TABLE setup_state DROP COLUMN mfa_failures",
    "ALTER TABLE setup_state DROP COLUMN locked",
    "ALTER TABLE setup_state DROP COLUMN last_step",
    // The author's name, filled in when the user is deleted, so the history still says who it was.
    "ALTER TABLE card_log ADD COLUMN by_name TEXT",

    // ---- Users now come from Chancela ----
    // This app no longer keeps accounts. `people` is only a copy of who may use the board
    // (active in Chancela, with a valid `role`), so the board can list who can be put in
    // charge of a task. The e-mail is the id of a person. `active` 0: no longer has access.
    `CREATE TABLE people (
      email TEXT PRIMARY KEY,
      role TEXT NOT NULL CHECK (role IN ('admin', 'basic')),
      active INTEGER NOT NULL DEFAULT 1
    )`,
    "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    // The people who were here before keep their place in the tasks: every old id
    // (usr_…, adm_…) becomes that person's e-mail. They show as inactive until Chancela
    // confirms them.
    "INSERT INTO people (email, role, active) SELECT lower(email), role, 0 FROM users",
    `UPDATE cards SET owners = (
      SELECT json_group_array(COALESCE((SELECT lower(u.email) FROM users u WHERE u.id = j.value), j.value)) FROM json_each(cards.owners) j
    ) WHERE owners <> '[]'`,
    "UPDATE cards SET owner_id = COALESCE((SELECT lower(email) FROM users WHERE id = cards.owner_id), owner_id) WHERE owner_id IS NOT NULL",
    "UPDATE cards SET created_by = COALESCE((SELECT lower(email) FROM users WHERE id = cards.created_by), created_by) WHERE created_by IS NOT NULL",
    "UPDATE card_log SET by = COALESCE((SELECT lower(email) FROM users WHERE id = card_log.by), by) WHERE by IS NOT NULL",
    // Accounts, passwords, invite links, sessions, API tokens and the roots of /setup are
    // gone for good. The audit log of /setup stays stored, with no screen.
    "DROP TABLE links",
    "DROP TABLE sessions",
    "DROP TABLE login_attempts",
    "DROP TABLE api_tokens",
    "DROP TABLE root_links",
    "DROP TABLE roots",
    "DROP TABLE setup_state",
    "DROP TABLE users",

    // ---- The app in English ----
    // Priorities and the topic field get English names. The default columns too, as long
    // as they still have the names they were created with.
    "UPDATE cards SET prio = CASE prio WHEN 'alta' THEN 'high' WHEN 'media' THEN 'medium' WHEN 'baixa' THEN 'low' ELSE prio END",
    "ALTER TABLE cards RENAME COLUMN tema TO topic",
    `UPDATE columns SET name = CASE name WHEN 'A fazer' THEN 'To do' WHEN 'Em andamento' THEN 'In progress' WHEN 'Em revisão' THEN 'In review' ELSE 'Done' END
      WHERE (id, name) IN (VALUES ('todo', 'A fazer'), ('doing', 'Em andamento'), ('review', 'Em revisão'), ('done', 'Concluído'))`,
  ]);
}
