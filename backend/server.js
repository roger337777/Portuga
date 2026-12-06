const express = require("express");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
});

const { notifyOwnerOfAppointment } = require("./services/appointmentNotificationService");
const { scheduleMonthlyAppointmentCleanup } = require("./services/appointmentCleanupService");

// ==========================================
// CONFIGURAÇÕES DO SERVIDOR
// ==========================================

const app = express();

const port = Number(process.env.PORT) || 3000;

const frontendCandidates = [
  process.env.FRONTEND_DIR ? path.resolve(process.env.FRONTEND_DIR) : null,
  path.join(__dirname, "..", "frontend"),
  path.join(process.cwd(), "frontend"),
  path.join(__dirname, "frontend"),
].filter(Boolean);
const frontendPath = frontendCandidates.find((candidate) =>
  fs.existsSync(path.join(candidate, "index.html"))
) || frontendCandidates[0];

const dataPath = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, "data");

const databasePath = path.join(dataPath, "portuga.sqlite");

const sessionCookie = "portuga_session";
const sessionLifetimeMs = 7 * 24 * 60 * 60 * 1000;

const sqliteUniqueConstraintCode = 2067;

const businessTimeZone = "America/Manaus";
const businessUtcOffset = "-04:00";

const secureCookie =
  process.env.NODE_ENV === "production" ? "; Secure" : "";

// ==========================================
// BANCO DE DADOS SQLITE
// ==========================================

// Cria a pasta do banco automaticamente.
fs.mkdirSync(dataPath, { recursive: true });

const database = new DatabaseSync(databasePath);

database.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS sessions_expiry_idx
  ON sessions(expires_at);

  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL,
    price TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 30
  );

  CREATE TABLE IF NOT EXISTS business_hours (
    day_of_week INTEGER PRIMARY KEY CHECK (day_of_week BETWEEN 0 AND 6),
    open_time TEXT NOT NULL,
    close_time TEXT NOT NULL,
    break_start TEXT NOT NULL,
    break_end TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    service_id INTEGER NOT NULL REFERENCES services(id),
    appointment_at TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS appointments_user_idx
  ON appointments(user_id, appointment_at);
`);

const serviceColumns = database
  .prepare("PRAGMA table_info(services)")
  .all();

if (!serviceColumns.some((column) => column.name === "duration_minutes")) {
  database.exec(`
    ALTER TABLE services
    ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 30
  `);
}

database
  .prepare("DELETE FROM sessions WHERE expires_at <= ?")
  .run(Date.now());

// ==========================================
// SERVIÇOS PADRÃO
// ==========================================

const defaultServices = [
  {
    name: "Corte",
    description: "Um visual alinhado com o seu estilo.",
    price: "Consulte",
    duration: 30,
  },
  {
    name: "Barba",
    description: "Cuidado e acabamento nos detalhes.",
    price: "Consulte",
    duration: 30,
  },
  {
    name: "Corte + barba",
    description: "Cuidado completo, do cabelo à barba.",
    price: "Consulte",
    duration: 30,
  },
];

const insertService = database.prepare(`
  INSERT OR IGNORE INTO services
  (name, description, price, duration_minutes)
  VALUES (?, ?, ?, ?)
`);

for (const service of defaultServices) {
  insertService.run(
    service.name,
    service.description,
    service.price,
    service.duration
  );
}

const insertBusinessHours = database.prepare(`
  INSERT OR IGNORE INTO business_hours
  (day_of_week, open_time, close_time, break_start, break_end)
  VALUES (?, '09:00', '21:00', '13:00', '14:30')
`);

for (let dayOfWeek = 1; dayOfWeek <= 6; dayOfWeek += 1) {
  insertBusinessHours.run(dayOfWeek);
}

// ==========================================
// SEGURANÇA E MIDDLEWARES
// ==========================================

app.disable("x-powered-by");

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        frameSrc: [
          "'self'",
          "https://maps.google.com",
          "https://www.google.com",
        ],
      },
    },
  })
);

app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Limite de requisições da API atingido. Tente novamente mais tarde.",
    },
  })
);

app.use(express.json({ limit: "10kb" }));

// ==========================================
// FUNÇÕES DE USUÁRIO E SESSÃO
// ==========================================

function getUserById(id) {
  return database
    .prepare("SELECT id, name, email FROM users WHERE id = ?")
    .get(id);
}

function getCookie(request, name) {
  const prefix = `${name}=`;

  const cookie = (request.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  return cookie ? cookie.slice(prefix.length) : null;
}

function createSession(userId, request, response) {
  if (request.sessionTokenHash) {
    database
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .run(request.sessionTokenHash);
  }

  const token = crypto.randomBytes(32).toString("base64url");

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  const expiresAt = Date.now() + sessionLifetimeMs;

  database
    .prepare(`
      INSERT INTO sessions (token_hash, user_id, expires_at)
      VALUES (?, ?, ?)
    `)
    .run(tokenHash, userId, expiresAt);

  response.setHeader(
    "Set-Cookie",
    `${sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secureCookie}`
  );
}

function passwordHash(password) {
  const salt = crypto.randomBytes(16);

  const derived = crypto.scryptSync(password, salt, 64);

  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

function verifyPassword(password, storedHash) {
  const [algorithm, saltText, hashText] = storedHash.split("$");

  if (algorithm !== "scrypt" || !saltText || !hashText) {
    return false;
  }

  const salt = Buffer.from(saltText, "base64url");
  const expected = Buffer.from(hashText, "base64url");

  const actual = crypto.scryptSync(password, salt, expected.length);

  return (
    expected.length === actual.length &&
    crypto.timingSafeEqual(expected, actual)
  );
}

// ==========================================
// FUNÇÕES DE DATA E HORÁRIO
// ==========================================

function getManausDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: businessTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function addCalendarDays(date, amount) {
  const [year, month, day] = date.split("-").map(Number);

  const next = new Date(
    Date.UTC(year, month - 1, day + amount)
  );

  return [
    next.getUTCFullYear(),
    String(next.getUTCMonth() + 1).padStart(2, "0"),
    String(next.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function addCalendarMonths(date, amount) {
  const [year, month, day] = date.split("-").map(Number);

  const nextMonth = new Date(
    Date.UTC(year, month - 1 + amount, 1)
  );

  const lastDay = new Date(
    Date.UTC(
      nextMonth.getUTCFullYear(),
      nextMonth.getUTCMonth() + 1,
      0
    )
  ).getUTCDate();

  return [
    nextMonth.getUTCFullYear(),
    String(nextMonth.getUTCMonth() + 1).padStart(2, "0"),
    String(Math.min(day, lastDay)).padStart(2, "0"),
  ].join("-");
}

function toUtcIso(date, time) {
  return new Date(
    `${date}T${time}:00${businessUtcOffset}`
  ).toISOString();
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);

  return hours * 60 + minutes;
}

function minutesToTime(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function getScheduledSlots(date, hours, durationMinutes) {
  if (!hours) return [];

  const slots = [];

  const open = timeToMinutes(hours.open_time);
  const close = timeToMinutes(hours.close_time);
  const breakStart = timeToMinutes(hours.break_start);
  const breakEnd = timeToMinutes(hours.break_end);

  for (
    let start = open;
    start + durationMinutes <= close;
    start += durationMinutes
  ) {
    if (
      start >= breakEnd ||
      start + durationMinutes <= breakStart
    ) {
      const time = minutesToTime(start);

      slots.push({
        time,
        appointmentAt: toUtcIso(date, time),
      });
    }
  }

  return slots;
}

function getAvailableSlots(
  date,
  hours,
  durationMinutes,
  bookedSlots,
  now = Date.now()
) {
  return getScheduledSlots(date, hours, durationMinutes)
    .filter(
      (slot) =>
        Date.parse(slot.appointmentAt) > now &&
        !bookedSlots.has(slot.appointmentAt)
    )
    .map((slot) => slot.time);
}

function getDateTimeInManaus(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: businessTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [part.type, part.value])
  );

  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`,
  };
}

// ==========================================
// AUTENTICAÇÃO AUTOMÁTICA
// ==========================================

app.use((request, response, next) => {
  const token = getCookie(request, sessionCookie);

  if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
    return next();
  }

  try {
    const tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    const session = database.prepare(`
      SELECT users.id, users.name, users.email, sessions.expires_at
      FROM sessions
      JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ?
    `).get(tokenHash);

    if (!session) return next();

    if (session.expires_at <= Date.now()) {
      database
        .prepare("DELETE FROM sessions WHERE token_hash = ?")
        .run(tokenHash);

      return next();
    }

    request.user = {
      id: session.id,
      name: session.name,
      email: session.email,
    };

    request.sessionTokenHash = tokenHash;

    return next();
  } catch (error) {
    return next(error);
  }
});

function requireUser(request, response, next) {
  if (!request.user) {
    return response.status(401).json({
      error: "Faça login para continuar.",
    });
  }

  return next();
}

// ==========================================
// ROTAS DA API
// ==========================================

app.get("/api/health", (_request, response) => {
  database.prepare("SELECT 1").get();

  response.json({
    status: "ok",
    database: "sqlite",
  });
});

app.get("/api/business", (_request, response) => {
  response.json({
    name: "Portuga",
    category: "Barbearia",
    city: "Manaus",
    state: "AM",
    location: {
      latitude: -3.0616602,
      longitude: -59.9384468,
      googleMapsUrl:
        "https://www.google.com/maps/dir/?api=1&destination=-3.0616602%2C-59.9384468",
    },
  });
});

app.get("/api/services", (_request, response) => {
  const services = database.prepare(
    "SELECT name, description, price FROM services ORDER BY id"
  ).all();

  response.json(services);
});

// ==========================================
// DISPONIBILIDADE DE HORÁRIOS
// ==========================================

app.get("/api/availability", (request, response) => {
  const month =
    typeof request.query.month === "string"
      ? request.query.month
      : "";

  const serviceName =
    typeof request.query.service === "string"
      ? request.query.service
      : "";

  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !serviceName
  ) {
    return response.status(400).json({
      error: "Informe mês e serviço válidos.",
    });
  }

  const today = getManausDate();
  const latestDate = addCalendarMonths(today, 12);

  if (
    month < today.slice(0, 7) ||
    month > latestDate.slice(0, 7)
  ) {
    return response.status(400).json({
      error: "O calendário permite agendamentos nos próximos 12 meses.",
    });
  }

  const service = database.prepare(
    "SELECT id, duration_minutes FROM services WHERE name = ?"
  ).get(serviceName);

  if (!service) {
    return response.status(400).json({
      error: "Selecione um serviço válido.",
    });
  }

  const [year, monthNumber] = month.split("-").map(Number);

  const daysInMonth = new Date(
    Date.UTC(year, monthNumber, 0)
  ).getUTCDate();

  const nextMonth = new Date(
    Date.UTC(year, monthNumber, 1)
  );

  const nextMonthStart = [
    nextMonth.getUTCFullYear(),
    String(nextMonth.getUTCMonth() + 1).padStart(2, "0"),
    "01",
  ].join("-");

  const firstDay = `${month}-01`;

  const bookedSlots = new Set(
    database.prepare(`
      SELECT appointment_at
      FROM appointments
      WHERE appointment_at >= ? AND appointment_at < ?
    `).all(
      toUtcIso(firstDay, "00:00"),
      toUtcIso(nextMonthStart, "00:00")
    ).map((appointment) => appointment.appointment_at)
  );

  const businessHours = new Map(
    database.prepare(`
      SELECT day_of_week, open_time, close_time, break_start, break_end
      FROM business_hours
    `).all().map((hours) => [hours.day_of_week, hours])
  );

  const days = {};

  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
    const date = `${month}-${String(dayNumber).padStart(2, "0")}`;

    if (date < today || date > latestDate) continue;

    const dayOfWeek = new Date(
      `${date}T00:00:00Z`
    ).getUTCDay();

    const slots = getAvailableSlots(
      date,
      businessHours.get(dayOfWeek),
      service.duration_minutes,
      bookedSlots
    );

    if (slots.length > 0) {
      days[date] = slots;
    }
  }

  return response.json({
    month,
    days,
  });
});

// ==========================================
// CADASTRO DE USUÁRIOS
// ==========================================

app.post(
  "/api/auth/register",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Muitas tentativas de cadastro. Tente novamente em 15 minutos.",
    },
  }),
  (request, response) => {
    const body = request.body || {};

    const name =
      typeof body.name === "string"
        ? body.name.trim()
        : "";

    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    const password =
      typeof body.password === "string"
        ? body.password
        : "";

    if (name.length < 2 || name.length > 80) {
      return response.status(400).json({
        error: "Informe seu nome (de 2 a 80 caracteres).",
      });
    }

    if (
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      return response.status(400).json({
        error: "Informe um e-mail válido.",
      });
    }

    if (password.length < 8 || password.length > 128) {
      return response.status(400).json({
        error: "A senha deve ter entre 8 e 128 caracteres.",
      });
    }

    try {
      const result = database.prepare(`
        INSERT INTO users (name, email, password_hash)
        VALUES (?, ?, ?)
      `).run(
        name,
        email,
        passwordHash(password)
      );

      const user = getUserById(
        Number(result.lastInsertRowid)
      );

      createSession(user.id, request, response);

      return response.status(201).json({
        user,
      });
    } catch (error) {
      if (error.errcode === sqliteUniqueConstraintCode) {
        return response.status(409).json({
          error: "Já existe uma conta com este e-mail.",
        });
      }

      throw error;
    }
  }
);

// ==========================================
// LOGIN
// ==========================================

app.post(
  "/api/auth/login",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Muitas tentativas de login. Tente novamente em 15 minutos.",
    },
  }),
  (request, response) => {
    const body = request.body || {};

    const email =
      typeof body.email === "string"
        ? body.email.trim().toLowerCase()
        : "";

    const password =
      typeof body.password === "string"
        ? body.password
        : "";

    if (!email || !password || password.length > 128) {
      return response.status(400).json({
        error: "Informe e-mail e senha.",
      });
    }

    const record = database.prepare(
      "SELECT id, password_hash FROM users WHERE email = ?"
    ).get(email);

    if (
      !record ||
      !verifyPassword(password, record.password_hash)
    ) {
      return response.status(401).json({
        error: "E-mail ou senha incorretos.",
      });
    }

    const user = getUserById(record.id);

    createSession(user.id, request, response);

    return response.json({
      user,
    });
  }
);

// ==========================================
// USUÁRIO LOGADO
// ==========================================

app.get("/api/auth/me", requireUser, (request, response) => {
  response.json({
    user: request.user,
  });
});

// ==========================================
// LOGOUT
// ==========================================

app.post("/api/auth/logout", (request, response) => {
  if (request.sessionTokenHash) {
    database
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .run(request.sessionTokenHash);
  }

  response.setHeader(
    "Set-Cookie",
    `${sessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie}`
  );

  return response.json({
    status: "ok",
  });
});

// ==========================================
// CONSULTAR AGENDAMENTOS
// ==========================================

app.get("/api/appointments", requireUser, (request, response) => {
  const appointments = database.prepare(`
    SELECT
      appointments.id,
      services.name AS service,
      appointments.appointment_at AS appointmentAt
    FROM appointments
    JOIN services
      ON services.id = appointments.service_id
    WHERE appointments.user_id = ?
    ORDER BY appointments.appointment_at
  `).all(request.user.id);

  response.json({
    appointments,
  });
});

// ==========================================
// CRIAR AGENDAMENTO
// ==========================================

app.post(
  "/api/appointments",
  requireUser,
  async (request, response) => {
    const body = request.body || {};

    const serviceName = body.service;
    const appointmentAt = body.appointmentAt;

    const parsedDate =
      typeof appointmentAt === "string"
        ? new Date(appointmentAt)
        : null;

    const service =
      typeof serviceName === "string"
        ? database.prepare(`
            SELECT id, name, duration_minutes
            FROM services
            WHERE name = ?
          `).get(serviceName)
        : null;

    if (!service) {
      return response.status(400).json({
        error: "Selecione um serviço válido.",
      });
    }

    if (
      !parsedDate ||
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.getTime() <= Date.now()
    ) {
      return response.status(400).json({
        error: "Escolha uma data e horário futuros válidos.",
      });
    }

    const localDateTime = getDateTimeInManaus(parsedDate);

    const dayOfWeek = new Date(
      `${localDateTime.date}T00:00:00Z`
    ).getUTCDay();

    const businessHours = database.prepare(`
      SELECT day_of_week, open_time, close_time, break_start, break_end
      FROM business_hours
      WHERE day_of_week = ?
    `).get(dayOfWeek);

    const slot = getScheduledSlots(
      localDateTime.date,
      businessHours,
      service.duration_minutes
    ).find(
      (scheduledSlot) =>
        scheduledSlot.appointmentAt === parsedDate.toISOString()
    );

    if (!slot) {
      return response.status(400).json({
        error: "Esse horário não está dentro do expediente disponível.",
      });
    }

    let result;

    try {
      result = database.prepare(`
        INSERT INTO appointments
        (user_id, service_id, appointment_at)
        VALUES (?, ?, ?)
      `).run(
        request.user.id,
        service.id,
        parsedDate.toISOString()
      );
    } catch (error) {
      if (error.errcode === sqliteUniqueConstraintCode) {
        return response.status(409).json({
          error: "Esse horário já foi reservado. Escolha outro.",
        });
      }

      throw error;
    }

    const appointmentId = Number(result.lastInsertRowid);

    const notificationDate = new Intl.DateTimeFormat("pt-BR", {
      timeZone: businessTimeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(parsedDate);

    const notificationTime = new Intl.DateTimeFormat("pt-BR", {
      timeZone: businessTimeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(parsedDate);

    const notification = {
      id: appointmentId,
      customerName: request.user.name,
      service: service.name,
      date: notificationDate,
      time: notificationTime,
    };

    try {
      await notifyOwnerOfAppointment(notification);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : String(error);

      console.error(
        "[notifications] unexpected notification failure:",
        message
      );
    }

    return response.status(201).json({
      appointment: {
        id: appointmentId,
        service: service.name,
        appointmentAt: parsedDate.toISOString(),
      },
    });
  }
);

// ==========================================
// CANCELAR AGENDAMENTO
// ==========================================

app.delete(
  "/api/appointments/:id",
  requireUser,
  (request, response) => {
    const appointmentId = Number(request.params.id);

    if (
      !Number.isSafeInteger(appointmentId) ||
      appointmentId < 1
    ) {
      return response.status(400).json({
        error: "Agendamento inválido.",
      });
    }

    const result = database.prepare(`
      DELETE FROM appointments
      WHERE id = ? AND user_id = ?
    `).run(
      appointmentId,
      request.user.id
    );

    if (result.changes === 0) {
      return response.status(404).json({
        error: "Agendamento não encontrado.",
      });
    }

    return response.json({
      status: "cancelled",
    });
  }
);

// ==========================================
// ROTA PARA API NÃO ENCONTRADA
// ==========================================

app.use("/api", (_request, response) => {
  response.status(404).json({
    error: "Endpoint da API não encontrado.",
  });
});

// ==========================================
// FRONTEND - PÁGINA INICIAL
// ==========================================

app.get("/", (_request, response, next) => {
  const indexPath = path.join(
    frontendPath,
    "index.html"
  );

  if (!fs.existsSync(indexPath)) {
    return response.status(404).send(
      `Página inicial não encontrada. Verifique se existe: ${indexPath}`
    );
  }

  return response.sendFile(indexPath, (error) => {
    if (error) {
      next(error);
    }
  });
});

// ==========================================
// ARQUIVOS ESTÁTICOS DO FRONTEND
// ==========================================

app.use(
  express.static(frontendPath, {
    extensions: ["html"],
  })
);

// ==========================================
// TRATAMENTO DE ERROS
// ==========================================

app.use((error, _request, response, _next) => {
  console.error(error);

  const status =
    Number(error.status) >= 400 &&
    Number(error.status) < 500
      ? Number(error.status)
      : 500;

  response.status(status).json({
    error:
      status === 400
        ? "Requisição inválida."
        : "Ocorreu um erro interno.",
  });
});

// ==========================================
// LIMPEZA AUTOMÁTICA DE AGENDAMENTOS
// ==========================================

scheduleMonthlyAppointmentCleanup(database, dataPath);

// ==========================================
// INICIALIZAÇÃO DO SERVIDOR
// ==========================================

app.listen(port, "0.0.0.0", () => {
  console.log(`Portuga disponível na porta ${port}`);

  console.log(`Frontend: ${frontendPath}`);

  console.log(
    `Index encontrado: ${fs.existsSync(
      path.join(frontendPath, "index.html")
    )}`
  );

  console.log(`SQLite: ${databasePath}`);
})