const authPanel = document.querySelector("#auth-panel");
const bookingPanel = document.querySelector("#booking-panel");
const registerForm = document.querySelector("#register-form");
const loginForm = document.querySelector("#login-form");
const authMessage = document.querySelector("#auth-message");
const serviceSelect = document.querySelector("#appointment-service");
const availabilityPicker = document.querySelector("#availability-picker");
const calendarGrid = document.querySelector("#calendar-grid");
const calendarMonth = document.querySelector("#calendar-month");
const calendarStatus = document.querySelector("#calendar-status");
const selectedDateTitle = document.querySelector("#selected-date-title");
const slotList = document.querySelector("#slot-list");
const appointmentForm = document.querySelector("#appointment-form");
const appointmentMessage = document.querySelector("#appointment-message");
const appointmentList = document.querySelector("#appointment-list");
const currentYear = document.querySelector("#current-year");
const businessTimeZone = "America/Manaus";
const businessUtcOffset = "-04:00";

currentYear.textContent = new Date().getFullYear();

function getBusinessDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: businessTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addMonths(date, amount) {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + amount, 1));
  const lastDay = new Date(Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    0,
  )).getUTCDate();
  return [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(Math.min(day, lastDay)).padStart(2, "0"),
  ].join("-");
}

function formatMonth(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthNumber - 1, 1)));
}

function formatDate(date) {
  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "full",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

async function requestJson(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options && options.headers) },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível concluir a solicitação.");
  return result;
}

function showMessage(element, message, isSuccess) {
  element.textContent = message;
  element.classList.toggle("is-success", isSuccess);
}

function setAuthMode(mode) {
  const isRegister = mode === "register";
  registerForm.hidden = !isRegister;
  loginForm.hidden = isRegister;
  document.querySelector("#register-tab").classList.toggle("is-active", isRegister);
  document.querySelector("#register-tab").setAttribute("aria-selected", String(isRegister));
  document.querySelector("#login-tab").classList.toggle("is-active", !isRegister);
  document.querySelector("#login-tab").setAttribute("aria-selected", String(!isRegister));
  showMessage(authMessage, "", false);
}

function renderAppointments(appointments) {
  appointmentList.replaceChildren();
  if (appointments.length === 0) {
    const empty = document.createElement("p");
    empty.className = "field-hint";
    empty.textContent = "Você ainda não tem agendamentos.";
    appointmentList.append(empty);
    return;
  }

  for (const appointment of appointments) {
    const row = document.createElement("article");
    row.className = "appointment-row";
    const details = document.createElement("p");
    details.textContent = `${appointment.service} · ${new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: businessTimeZone,
    }).format(new Date(appointment.appointmentAt))}`;
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cancel-appointment";
    cancel.dataset.appointmentId = appointment.id;
    cancel.textContent = "Cancelar";
    row.append(details, cancel);
    appointmentList.append(row);
  }
}

async function loadAppointments() {
  const result = await requestJson("/api/appointments", { method: "GET" });
  renderAppointments(result.appointments);
}

let currentDate = getBusinessDate();
let currentMonth = currentDate.slice(0, 7);
const firstMonth = currentMonth;
const lastDate = addMonths(currentDate, 12);
const lastMonth = lastDate.slice(0, 7);
let availableDays = {};
let selectedDate = "";
let selectedTime = "";
let availabilityRequest = 0;

function renderCalendar() {
  const [year, month] = currentMonth.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const weekDays = ["D", "S", "T", "Q", "Q", "S", "S"];

  calendarMonth.textContent = formatMonth(currentMonth);
  document.querySelector("#previous-month").disabled = currentMonth <= firstMonth;
  document.querySelector("#next-month").disabled = currentMonth >= lastMonth;
  calendarGrid.replaceChildren();

  for (const dayName of weekDays) {
    const weekday = document.createElement("span");
    weekday.className = "calendar-weekday";
    weekday.textContent = dayName;
    calendarGrid.append(weekday);
  }

  for (let blank = 0; blank < firstWeekday; blank += 1) {
    const emptyCell = document.createElement("span");
    emptyCell.className = "calendar-empty";
    calendarGrid.append(emptyCell);
  }

  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
    const date = `${currentMonth}-${String(dayNumber).padStart(2, "0")}`;
    const times = availableDays[date] || [];
    const dayButton = document.createElement("button");
    dayButton.type = "button";
    dayButton.className = "calendar-day";
    dayButton.textContent = String(dayNumber);
    dayButton.setAttribute("aria-label", formatDate(date));
    dayButton.disabled = date < currentDate || date > lastDate || times.length === 0;
    if (times.length > 0) dayButton.classList.add("is-available");
    if (date === selectedDate) {
      dayButton.classList.add("is-selected");
      dayButton.setAttribute("aria-pressed", "true");
    }
    dayButton.addEventListener("click", () => selectDate(date));
    calendarGrid.append(dayButton);
  }
}

function renderTimeSlots() {
  slotList.replaceChildren();
  appointmentForm.hidden = true;
  selectedTime = "";

  if (!selectedDate) {
    selectedDateTitle.textContent = "Selecione um dia disponível";
    const hint = document.createElement("p");
    hint.className = "field-hint";
    hint.textContent = "Os horários livres aparecerão aqui.";
    slotList.append(hint);
    return;
  }

  selectedDateTitle.textContent = formatDate(selectedDate);
  const times = availableDays[selectedDate] || [];
  if (times.length === 0) {
    const hint = document.createElement("p");
    hint.className = "field-hint";
    hint.textContent = "Não há mais horários livres para este dia.";
    slotList.append(hint);
    return;
  }

  for (const time of times) {
    const timeButton = document.createElement("button");
    timeButton.type = "button";
    timeButton.className = "time-slot";
    timeButton.textContent = time;
    timeButton.addEventListener("click", () => {
      selectedTime = time;
      document.querySelector("#selected-service").value = serviceSelect.value;
      document.querySelector("#selected-appointment-at").value =
        new Date(`${selectedDate}T${time}:00${businessUtcOffset}`).toISOString();
      document.querySelector("#selection-summary").textContent =
        `${serviceSelect.value} · ${formatDate(selectedDate)} às ${time}`;
      appointmentForm.hidden = false;
      for (const option of slotList.querySelectorAll(".time-slot")) {
        option.classList.toggle("is-selected", option === timeButton);
      }
    });
    slotList.append(timeButton);
  }
}

function selectDate(date) {
  selectedDate = date;
  renderCalendar();
  renderTimeSlots();
}

async function loadAvailability() {
  const requestId = ++availabilityRequest;
  selectedDate = "";
  selectedTime = "";
  availableDays = {};
  appointmentForm.hidden = true;
  renderCalendar();
  renderTimeSlots();

  if (!serviceSelect.value) {
    calendarStatus.textContent = "Escolha um serviço para consultar os horários.";
    return;
  }

  calendarStatus.textContent = "Carregando os dias disponíveis…";
  const query = new URLSearchParams({ month: currentMonth, service: serviceSelect.value });
  try {
    const result = await requestJson(`/api/availability?${query}`, { method: "GET" });
    if (requestId !== availabilityRequest) return;
    availableDays = result.days;
    renderCalendar();
    const count = Object.keys(availableDays).length;
    calendarStatus.textContent = count
      ? `${count} dia(s) com horários disponíveis.`
      : "Não há horários disponíveis neste mês.";
  } catch (error) {
    if (requestId !== availabilityRequest) return;
    calendarStatus.textContent = error.message;
  }
}

async function showBookingPanel(user) {
  authPanel.hidden = true;
  bookingPanel.hidden = false;
  document.querySelector("#welcome-message").textContent = `Olá, ${user.name}. Escolha um serviço, dia e horário.`;
  try {
    const [services] = await Promise.all([
      requestJson("/api/services", { method: "GET" }),
      loadAppointments(),
    ]);
    serviceSelect.replaceChildren(new Option("Selecione um serviço", ""));
    for (const service of services) serviceSelect.add(new Option(service.name, service.name));
    serviceSelect.value = services[0] ? services[0].name : "";
    availabilityPicker.hidden = false;
    await loadAvailability();
  } catch (error) {
    showMessage(appointmentMessage, error.message, false);
  }
}

async function checkSession() {
  try {
    const result = await requestJson("/api/auth/me", { method: "GET" });
    await showBookingPanel(result.user);
  } catch (error) {
    if (error.message !== "Faça login para continuar.") {
      console.error(error);
      showMessage(authMessage, error.message, false);
    }
    authPanel.hidden = false;
    bookingPanel.hidden = true;
  }
}

document.querySelector("#register-tab").addEventListener("click", () => setAuthMode("register"));
document.querySelector("#login-tab").addEventListener("click", () => setAuthMode("login"));
serviceSelect.addEventListener("change", loadAvailability);

document.querySelector("#previous-month").addEventListener("click", () => {
  if (currentMonth <= firstMonth) return;
  currentMonth = addMonths(`${currentMonth}-01`, -1).slice(0, 7);
  loadAvailability();
});

document.querySelector("#next-month").addEventListener("click", () => {
  if (currentMonth >= lastMonth) return;
  currentMonth = addMonths(`${currentMonth}-01`, 1).slice(0, 7);
  loadAvailability();
});

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = registerForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  try {
    const result = await requestJson("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(new FormData(registerForm))),
    });
    await showBookingPanel(result.user);
  } catch (error) {
    showMessage(authMessage, error.message, false);
  } finally {
    submitButton.disabled = false;
  }
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = loginForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  try {
    const result = await requestJson("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(new FormData(loginForm))),
    });
    await showBookingPanel(result.user);
  } catch (error) {
    showMessage(authMessage, error.message, false);
  } finally {
    submitButton.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    await requestJson("/api/auth/logout", { method: "POST", body: "{}" });
    bookingPanel.hidden = true;
    authPanel.hidden = false;
    setAuthMode("login");
  } catch (error) {
    showMessage(appointmentMessage, error.message, false);
  }
});

appointmentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitButton = appointmentForm.querySelector("button[type=submit]");
  submitButton.disabled = true;
  try {
    const formData = new FormData(appointmentForm);
    await requestJson("/api/appointments", {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(formData)),
    });
    showMessage(appointmentMessage, "Agendamento salvo com sucesso.", true);
    await Promise.all([loadAppointments(), loadAvailability()]);
  } catch (error) {
    showMessage(appointmentMessage, error.message, false);
  } finally {
    submitButton.disabled = false;
  }
});

appointmentList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-appointment-id]");
  if (!button) return;
  button.disabled = true;
  try {
    await requestJson(`/api/appointments/${button.dataset.appointmentId}`, { method: "DELETE" });
    showMessage(appointmentMessage, "Agendamento cancelado.", true);
    await Promise.all([loadAppointments(), loadAvailability()]);
  } catch (error) {
    showMessage(appointmentMessage, error.message, false);
    button.disabled = false;
  }
});

renderCalendar();
renderTimeSlots();
checkSession();
