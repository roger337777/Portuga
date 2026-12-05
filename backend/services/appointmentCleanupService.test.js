const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { cleanupOldAppointments } = require("./appointmentCleanupService");

const now = new Date("2026-12-05T16:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function openTestDatabase() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "portuga-cleanup-test-"));
  const databasePath = path.join(directory, "portuga.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE services (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      price TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 30
    );
    CREATE TABLE business_hours (
      day_of_week INTEGER PRIMARY KEY CHECK (day_of_week BETWEEN 0 AND 6),
      open_time TEXT NOT NULL,
      close_time TEXT NOT NULL,
      break_start TEXT NOT NULL,
      break_end TEXT NOT NULL
    );
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      service_id INTEGER NOT NULL REFERENCES services(id),
      appointment_at TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX appointments_user_idx ON appointments(user_id, appointment_at);
  `);
  database.prepare(
    "INSERT INTO users (name, email, password_hash) VALUES ('Test User', 'test@example.com', 'test-hash')",
  ).run();
  database.prepare(
    "INSERT INTO services (name, description, price) VALUES ('Corte', 'Test service', '10')",
  ).run();
  return { database, directory, databasePath };
}

function insertAppointment(database, appointmentAt, userId = 1) {
  return database.prepare(
    "INSERT INTO appointments (user_id, service_id, appointment_at) VALUES (?, 1, ?)",
  ).run(userId, appointmentAt);
}

test("backs up before deleting only appointments older than 90 days", (t) => {
  const { database, directory } = openTestDatabase();
  t.after(() => {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const oldDate = new Date(now.getTime() - 91 * DAY_MS).toISOString();
  const boundaryDate = new Date(now.getTime() - 90 * DAY_MS).toISOString();
  const futureDate = new Date(now.getTime() + DAY_MS).toISOString();
  insertAppointment(database, oldDate);
  insertAppointment(database, boundaryDate);
  insertAppointment(database, futureDate);

  const result = cleanupOldAppointments(database, { dataPath: directory, now });

  assert.equal(result.deletedCount, 1);
  assert.ok(result.backupPath);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 2);
  assert.deepEqual(
    database.prepare("SELECT appointment_at FROM appointments ORDER BY appointment_at").all()
      .map((row) => row.appointment_at),
    [boundaryDate, futureDate],
  );

  const backup = new DatabaseSync(result.backupPath, { readOnly: true });
  try {
    assert.equal(backup.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 3);
  } finally {
    backup.close();
  }
});

test("does not overwrite an earlier backup", (t) => {
  const { database, directory } = openTestDatabase();
  t.after(() => {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  insertAppointment(database, new Date(now.getTime() - 91 * DAY_MS).toISOString());
  const first = cleanupOldAppointments(database, { dataPath: directory, now });
  insertAppointment(database, new Date(now.getTime() - 92 * DAY_MS).toISOString());
  const second = cleanupOldAppointments(database, { dataPath: directory, now });

  assert.notEqual(first.backupPath, second.backupPath);
  assert.ok(fs.existsSync(first.backupPath));
  assert.ok(fs.existsSync(second.backupPath));
});

test("skips cleanup when the database has an unsupported table", (t) => {
  const { database, directory } = openTestDatabase();
  t.after(() => {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  insertAppointment(database, new Date(now.getTime() - 91 * DAY_MS).toISOString());
  database.exec("CREATE TABLE future_table (id INTEGER PRIMARY KEY)");

  assert.throws(
    () => cleanupOldAppointments(database, { dataPath: directory, now }),
    /supported schema/,
  );
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 1);
  assert.equal(fs.existsSync(path.join(directory, "backups")), false);
});

test("skips cleanup when foreign-key relationships are inconsistent", (t) => {
  const { database, directory } = openTestDatabase();
  t.after(() => {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  database.exec("PRAGMA foreign_keys = OFF");
  insertAppointment(database, new Date(now.getTime() - 91 * DAY_MS).toISOString(), 999);
  database.exec("PRAGMA foreign_keys = ON");

  assert.throws(
    () => cleanupOldAppointments(database, { dataPath: directory, now }),
    /foreign-key check failed/,
  );
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM appointments").get().count, 1);
});
