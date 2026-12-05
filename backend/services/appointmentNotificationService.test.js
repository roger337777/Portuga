const test = require("node:test");
const assert = require("node:assert/strict");
const { notifyOwnerOfAppointment } = require("./appointmentNotificationService");

const appointment = {
  id: 42,
  customerName: "João Silva",
  service: "Corte + barba",
  date: "10/12/2026",
  time: "15:00",
};
const envNames = [
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "OWNER_EMAIL",
  "WHATSAPP_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "OWNER_WHATSAPP",
  "WHATSAPP_GRAPH_API_VERSION",
  "WHATSAPP_TEMPLATE_NAME",
  "WHATSAPP_TEMPLATE_LANGUAGE",
];
let originalFetch;
let originalConsoleError;
let originalEnvironment;
let calls;
let loggedErrors;

function configureEnvironment() {
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Portuga <notifications@example.com>";
  process.env.OWNER_EMAIL = "owner@example.com";
  process.env.WHATSAPP_TOKEN = "test-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";
  process.env.OWNER_WHATSAPP = "+5511999999999";
  process.env.WHATSAPP_GRAPH_API_VERSION = "v23.0";
  process.env.WHATSAPP_TEMPLATE_NAME = "novo_agendamento_portuga";
  process.env.WHATSAPP_TEMPLATE_LANGUAGE = "pt_BR";
}

function installFetchMock({ whatsappStatus = 200, emailStatus = 200 } = {}) {
  calls = [];
  global.fetch = async (url, options) => {
    const call = { url: String(url), options, body: JSON.parse(options.body) };
    calls.push(call);
    if (call.url.includes("graph.facebook.com")) {
      const body = whatsappStatus < 300 ? { messages: [{ id: "wamid.test" }] } : { error: "test" };
      return new Response(JSON.stringify(body), { status: whatsappStatus });
    }
    if (call.url.includes("api.resend.com")) {
      const body = emailStatus < 300 ? { id: "email.test" } : { message: "test error" };
      return new Response(JSON.stringify(body), { status: emailStatus });
    }
    throw new Error(`Unexpected external request: ${call.url}`);
  };
}

test.beforeEach(() => {
  originalFetch = global.fetch;
  originalConsoleError = console.error;
  originalEnvironment = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  configureEnvironment();
  loggedErrors = [];
  console.error = (...args) => loggedErrors.push(args.join(" "));
});

test.afterEach(() => {
  global.fetch = originalFetch;
  console.error = originalConsoleError;
  for (const name of envNames) {
    if (originalEnvironment[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnvironment[name];
  }
});

test("sends the owner email and approved WhatsApp template with appointment details", async () => {
  installFetchMock();

  await notifyOwnerOfAppointment(appointment);

  assert.equal(calls.length, 2);
  const whatsapp = calls.find((call) => call.url.includes("graph.facebook.com"));
  const email = calls.find((call) => call.url.includes("api.resend.com"));
  assert.equal(whatsapp.body.messaging_product, "whatsapp");
  assert.equal(whatsapp.body.to, "5511999999999");
  assert.deepEqual(
    whatsapp.body.template.components[0].parameters.map((parameter) => parameter.text),
    ["João Silva", "Corte + barba", "10/12/2026", "15:00"],
  );
  assert.equal(email.body.subject, "Novo agendamento na Barbearia Portuga!");
  assert.deepEqual(email.body.to, ["owner@example.com"]);
  assert.match(email.body.text, /Cliente: João Silva/);
  assert.deepEqual(loggedErrors, []);
});

test("email is still sent when WhatsApp rejects the notification", async () => {
  installFetchMock({ whatsappStatus: 500 });

  await notifyOwnerOfAppointment(appointment);

  assert.equal(calls.length, 2);
  assert.ok(calls.some((call) => call.url.includes("api.resend.com")));
  assert.ok(loggedErrors.some((line) => line.includes("WhatsApp delivery failed")));
});

test("WhatsApp is still sent when Resend rejects the email", async () => {
  installFetchMock({ emailStatus: 500 });

  await notifyOwnerOfAppointment(appointment);

  assert.equal(calls.length, 2);
  assert.ok(calls.some((call) => call.url.includes("graph.facebook.com")));
  assert.ok(loggedErrors.some((line) => line.includes("email delivery failed")));
});
