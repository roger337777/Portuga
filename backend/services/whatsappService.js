const DEFAULT_TEMPLATE_NAME = "novo_agendamento_portuga";
const DEFAULT_TEMPLATE_LANGUAGE = "pt_BR";

function requiredConfiguration() {
  const missing = [
    "WHATSAPP_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
    "OWNER_WHATSAPP",
    "WHATSAPP_GRAPH_API_VERSION",
  ].filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`WhatsApp notifications are not configured: ${missing.join(", ")}.`);
  }
}

async function sendNewAppointmentWhatsApp(appointment) {
  requiredConfiguration();
  const ownerPhone = process.env.OWNER_WHATSAPP.replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(ownerPhone)) {
    throw new Error("OWNER_WHATSAPP must include the country code and contain 8 to 15 digits.");
  }

  const apiVersion = process.env.WHATSAPP_GRAPH_API_VERSION;
  if (!/^v\d+\.\d+$/.test(apiVersion)) {
    throw new Error("WHATSAPP_GRAPH_API_VERSION must use the Meta format, for example vXX.0.");
  }
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME || DEFAULT_TEMPLATE_NAME;
  const templateLanguage = process.env.WHATSAPP_TEMPLATE_LANGUAGE || DEFAULT_TEMPLATE_LANGUAGE;
  if (!/^[a-z0-9_]+$/.test(templateName) || !/^[a-z]{2}_[A-Z]{2}$/.test(templateLanguage)) {
    throw new Error("WhatsApp template name or language code has an invalid format.");
  }

  const response = await fetch(
    `https://graph.facebook.com/${apiVersion}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: ownerPhone,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLanguage },
          components: [{
            type: "body",
            parameters: [
              { type: "text", text: appointment.customerName },
              { type: "text", text: appointment.service },
              { type: "text", text: appointment.date },
              { type: "text", text: appointment.time },
            ],
          }],
        },
      }),
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    throw new Error(`WhatsApp Cloud API returned HTTP ${response.status}.`);
  }

  const result = await response.json();
  if (!Array.isArray(result.messages) || !result.messages[0]?.id) {
    throw new Error("WhatsApp Cloud API did not confirm the notification request.");
  }
}

module.exports = { sendNewAppointmentWhatsApp };
