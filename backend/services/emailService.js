const { Resend } = require("resend");

function requiredConfiguration() {
  const missing = ["RESEND_API_KEY", "EMAIL_FROM", "OWNER_EMAIL"]
    .filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Email notifications are not configured: ${missing.join(", ")}.`);
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]);
}

async function sendNewAppointmentEmail(appointment) {
  requiredConfiguration();
  const resend = new Resend(process.env.RESEND_API_KEY);
  const safeName = escapeHtml(appointment.customerName);
  const safeService = escapeHtml(appointment.service);
  const safeDate = escapeHtml(appointment.date);
  const safeTime = escapeHtml(appointment.time);
  const { error } = await resend.emails.send(
    {
      from: process.env.EMAIL_FROM,
      to: [process.env.OWNER_EMAIL],
      subject: "Novo agendamento na Barbearia Portuga!",
      text: [
        "Novo agendamento na Barbearia Portuga!",
        `Cliente: ${appointment.customerName}`,
        `Serviço: ${appointment.service}`,
        `Data: ${appointment.date}`,
        `Horário: ${appointment.time}`,
      ].join("\n"),
      html: [
        "<h1>Novo agendamento na Barbearia Portuga!</h1>",
        `<p><strong>Cliente:</strong> ${safeName}</p>`,
        `<p><strong>Serviço:</strong> ${safeService}</p>`,
        `<p><strong>Data:</strong> ${safeDate}</p>`,
        `<p><strong>Horário:</strong> ${safeTime}</p>`,
      ].join(""),
      idempotencyKey: `appointment-notification/${appointment.id}`,
    }, {
      signal: AbortSignal.timeout(10000),
    },
  );

  if (error) {
    throw new Error(`Resend rejected the notification: ${error.message}`);
  }
}

module.exports = { sendNewAppointmentEmail };
