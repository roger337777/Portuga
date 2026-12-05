const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 90;
const MAX_TIMEOUT_MS = 2_147_000_000;
const EXPECTED_TABLES = [
  "appointments",
  "business_hours",
  "services",
  "sessions",
  "users",
];
const EXPECTED_APPOINTMENT_COLUMNS = [
  ["id", "INTEGER"],
  ["user_id", "INTEGER"],
  ["service_id", "INTEGER"],
  ["appointment_at", "TEXT"],
  ["created_at", "TEXT"],
];
const EXPECTED_APPOINTMENT_FOREIGN_KEYS = [
  "service_id->services.id:NO ACTION:NO ACTION",
  "user_id->users.id:NO ACTION:CASCADE",
];
const ISO_UTC_TIMESTAMP_PATTERN =
  "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z";

function assertSafeDatabase(database) {
  const tables = database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name
  `).all().map((table) => table.name);
  if (JSON.stringify(tables) !== JSON.stringify(EXPECTED_TABLES)) {
    throw new Error("Database tables differ from the supported schema; cleanup was skipped.");
  }

  const extraObjects = database.prepare(`
    SELECT name FROM sqlite_master WHERE type IN ('view', 'trigger') LIMIT 1
  `).get();
  if (extraObjects) {
    throw new Error("Database contains a view or trigger not supported by cleanup; cleanup was skipped.");
  }

  const columns = database.prepare("PRAGMA table_info(appointments)").all()
    .map((column) => [column.name, column.type.toUpperCase()]);
  if (JSON.stringify(columns) !== JSON.stringify(EXPECTED_APPOINTMENT_COLUMNS)) {
    throw new Error("Appointment columns differ from the supported schema; cleanup was skipped.");
  }

  const appointmentForeignKeys = database.prepare("PRAGMA foreign_key_list(appointments)").all()
    .map((foreignKey) =>
      `${foreignKey.from}->${foreignKey.table}.${foreignKey.to}:${foreignKey.on_update}:${foreignKey.on_delete}`)
    .sort();
  if (JSON.stringify(appointmentForeignKeys) !== JSON.stringify(EXPECTED_APPOINTMENT_FOREIGN_KEYS)) {
    throw new Error("Appointment relationships differ from the supported schema; cleanup was skipped.");
  }

  for (const table of tables) {
    const foreignKeys = database.prepare(`PRAGMA foreign_key_list("${table}")`).all();
    if (foreignKeys.some((foreignKey) => foreignKey.table === "appointments")) {
      throw new Error("Other tables reference appointments; cleanup was skipped.");
    }
  }

  const integrity = database.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
    throw new Error("SQLite integrity check failed; cleanup was skipped.");
  }

  const foreignKeyViolations = database.prepare("PRAGMA foreign_key_check").all();
  if (foreignKeyViolations.length > 0) {
    throw new Error("SQLite foreign-key check failed; cleanup was skipped.");
  }

  const invalidAppointmentDate = database.prepare(`
    SELECT id FROM appointments
    WHERE typeof(appointment_at) <> 'text'
      OR appointment_at NOT GLOB ?
      OR julianday(appointment_at) IS NULL
    LIMIT 1
  `).get(ISO_UTC_TIMESTAMP_PATTERN);
  if (invalidAppointmentDate) {
    throw new Error("An appointment has an invalid date; cleanup was skipped.");
  }
}

function createBackup(database, dataPath, now) {
  const backupDirectory = path.join(dataPath, "backups");
  fs.mkdirSync(backupDirectory, { recursive: true });

  const timestamp = now.toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(
    backupDirectory,
    `portuga-before-appointment-cleanup-${timestamp}-${crypto.randomUUID()}.sqlite`,
  );
  if (fs.existsSync(backupPath)) {
    throw new Error("A backup with the generated name already exists; cleanup was skipped.");
  }

  const escapedPath = backupPath.replace(/'/g, "''");
  database.exec(`VACUUM INTO '${escapedPath}'`);
  return backupPath;
}

function cleanupOldAppointments(database, { dataPath, now = new Date() }) {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("Cleanup time must be a valid Date.");
  }

  assertSafeDatabase(database);

  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY_MS).toISOString();
  const currentTime = now.toISOString();
  const candidates = database.prepare(`
    SELECT id, user_id, service_id, appointment_at, created_at
    FROM appointments
    WHERE appointment_at < ? AND appointment_at <= ?
    ORDER BY appointment_at
  `).all(cutoff, currentTime);

  if (candidates.length === 0) {
    console.log("[appointments cleanup] 0 agendamentos excluídos.");
    return { deletedCount: 0, backupPath: null };
  }

  const backupPath = createBackup(database, dataPath, now);
  let transactionStarted = false;
  let deletedCount = 0;
  try {
    database.exec("BEGIN IMMEDIATE");
    transactionStarted = true;
    assertSafeDatabase(database);

    const deleteAppointment = database.prepare(`
      DELETE FROM appointments
      WHERE id = ?
        AND user_id = ?
        AND service_id = ?
        AND appointment_at = ?
        AND created_at = ?
        AND appointment_at < ?
        AND appointment_at <= ?
    `);
    for (const appointment of candidates) {
      deletedCount += Number(deleteAppointment.run(
        appointment.id,
        appointment.user_id,
        appointment.service_id,
        appointment.appointment_at,
        appointment.created_at,
        cutoff,
        currentTime,
      ).changes);
    }

    database.exec("COMMIT");
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      try {
        database.exec("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Appointment cleanup failed and its transaction could not be rolled back.",
        );
      }
    }
    throw error;
  }

  console.log(`[appointments cleanup] ${deletedCount} agendamentos excluídos. Backup: ${backupPath}`);
  return { deletedCount, backupPath };
}

function scheduleMonthlyAppointmentCleanup(database, dataPath) {
  function scheduleNextRun() {
    const now = new Date();
    const nextRun = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 3));
    const delay = Math.max(0, Math.min(nextRun.getTime() - now.getTime(), MAX_TIMEOUT_MS));

    setTimeout(() => {
      if (Date.now() < nextRun.getTime()) {
        scheduleNextRun();
        return;
      }

      try {
        cleanupOldAppointments(database, { dataPath });
      } catch (error) {
        console.error("[appointments cleanup] Falha na limpeza mensal:", error);
      }
      scheduleNextRun();
    }, delay);
  }

  scheduleNextRun();
}

module.exports = {
  cleanupOldAppointments,
  scheduleMonthlyAppointmentCleanup,
};
