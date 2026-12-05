const { sendNewAppointmentEmail } = require("./emailService");
const { sendNewAppointmentWhatsApp } = require("./whatsappService");

async function notifyOwnerOfAppointment(appointment) {
  const results = await Promise.allSettled([
    sendNewAppointmentWhatsApp(appointment),
    sendNewAppointmentEmail(appointment),
  ]);
  const channels = ["WhatsApp", "email"];

  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result.status === "rejected") {
      const message = result.reason instanceof Error
        ? result.reason.message
        : String(result.reason);
      console.error(`[notifications] ${channels[index]} delivery failed: ${message}`);
    }
  }
}

module.exports = { notifyOwnerOfAppointment };
