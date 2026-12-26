const API_URL = "https://mental-health-score-6one.onrender.com/predict";
const TIMEOUT_MS = 60000;

const NUMBER_FIELDS = [
  "age", "avg_daily_usage_hours", "daily_unlocks",
  "study_hours", "physical_activity_hours", "sleep_hours_per_night",
];
const INTEGER_FIELDS = ["age", "daily_unlocks"];
const ALL_FIELDS = [
  "age", "gender", "country", "academic_level", "most_used_platform", "purpose_of_use",
  "avg_daily_usage_hours", "daily_unlocks", "study_hours", "physical_activity_hours",
  "sleep_hours_per_night", "stress_level",
];
const DAY_FIELDS = {
  usage: "avg_daily_usage_hours",
  study: "study_hours",
  activity: "physical_activity_hours",
  sleep: "sleep_hours_per_night",
};

// The backend matches these names exactly (case-sensitive); anything else counts as "Other".
const COUNTRIES = ["Other", "India", "USA", "Canada", "Australia", "UK", "Germany", "Mexico", "Turkey", "France"];
const COUNTRY_ALIASES = {
  "us": "USA", "u.s.": "USA", "u.s.a.": "USA", "united states": "USA",
  "united states of america": "USA", "united kingdom": "UK", "u.k.": "UK", "türkiye": "Turkey",
};

const form = document.getElementById("predict-form");
const resultCard = document.getElementById("result");
const submitBtn = document.getElementById("submit-btn");
const staleNote = document.getElementById("stale-note");
let activeRequest = null;

const getValue = (name) => String(new FormData(form).get(name) ?? "").trim();
const getControl = (name) => form.querySelector(`[name="${name}"]`);
const getLabel = (name) => {
  const field = getControl(name).closest(".field");
  return field.querySelector("label, .label").textContent;
};

function normalizeCountry(value) {
  const key = value.toLowerCase();
  return COUNTRY_ALIASES[key] ?? COUNTRIES.find((c) => c.toLowerCase() === key) ?? value;
}

/* ---------- Validation ---------- */
function validateField(name) {
  const control = getControl(name);
  const value = getValue(name);

  // A number input holding text such as "e" reports an empty value plus badInput.
  if (control.validity.badInput) return "Enter a valid number.";
  if (!value) return control.type === "radio" || control.tagName === "SELECT"
    ? "Choose an option." : "This field is required.";

  if (NUMBER_FIELDS.includes(name)) {
    const number = Number(value);
    const min = Number(control.min);
    const max = control.max === "" ? Infinity : Number(control.max);
    if (!Number.isFinite(number)) return "Enter a valid number.";
    if (INTEGER_FIELDS.includes(name) && !Number.isInteger(number)) return "Enter a whole number.";
    if (number < min || number > max) {
      return max === Infinity ? `Enter ${min} or more.` : `Enter a value from ${min} to ${max}.`;
    }
  }
  return "";
}

function showFieldError(name, message) {
  const control = getControl(name);
  const field = control.closest(".field");
  field.querySelector(".field-error")?.remove();
  field.classList.toggle("invalid", Boolean(message));
  form.querySelectorAll(`[name="${name}"]`).forEach((el) => {
    el.setAttribute("aria-invalid", String(Boolean(message)));
    el.removeAttribute("aria-describedby");
  });
  if (!message) return;

  const note = document.createElement("span");
  note.className = "field-error";
  note.id = `${name}-error`;
  note.textContent = message;
  field.append(note);
  form.querySelectorAll(`[name="${name}"]`).forEach((el) => el.setAttribute("aria-describedby", note.id));
}

function validateForm() {
  const invalid = ALL_FIELDS.filter((name) => {
    const message = validateField(name);
    showFieldError(name, message);
    return message;
  });
  if (invalid.length) getControl(invalid[0]).focus();
  return invalid.length === 0;
}

/* ---------- 24-hour day bar ---------- */
function updateDayBar() {
  const hours = Object.entries(DAY_FIELDS).map(([kind, name]) => {
    const n = Number(getValue(name));
    return [kind, n > 0 && n <= 24 ? n : 0];
  });
  const total = hours.reduce((sum, [, n]) => sum + n, 0);
  const scale = Math.max(total, 24);

  hours.forEach(([kind, n]) => {
    document.querySelector(`.day-bar i[data-kind="${kind}"]`).style.width = `${(n / scale) * 100}%`;
  });

  const rounded = Math.round(total * 10) / 10;
  const note = document.getElementById("day-note");
  if (!total) note.textContent = "Enter your hours to see how they fill a 24-hour day.";
  else if (total > 24) note.textContent = `These add up to ${rounded} hours. Check them, unless some activities overlap.`;
  else note.textContent = `${rounded} of 24 hours accounted for.`;
}

/* ---------- API ---------- */
function buildPayload() {
  return Object.fromEntries(ALL_FIELDS.map((name) => {
    let value = getValue(name);
    if (NUMBER_FIELDS.includes(name)) value = Number(value);
    if (name === "country") value = normalizeCountry(value);
    return [name, value];
  }));
}

class ApiError extends Error {
  constructor(title, message, details = []) {
    super(message);
    this.title = title;
    this.details = details; // [{ field, message }]
  }
}

async function requestPrediction(payload, signal) {
  const response = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => null);

  if (response.status === 422) {
    const details = Array.isArray(data?.detail)
      ? data.detail.map((d) => ({ field: d.loc?.at(-1), message: d.msg }))
      : [];
    throw new ApiError("Check your answers", "The server rejected some of the values.", details);
  }
  if (!response.ok) {
    throw new ApiError("Server error", `The API returned status ${response.status}. Check the Uvicorn terminal for details.`);
  }

  const score = data?.predicted_mental_health_score;
  if (typeof score !== "number" || !Number.isFinite(score)) {
    throw new ApiError("Unexpected response", "The API reply did not contain a score.");
  }
  return score;
}

/* ---------- Result card ---------- */
function setState(state) {
  resultCard.dataset.state = state;
  submitBtn.disabled = state === "loading";
  submitBtn.textContent = state === "loading" ? "Predicting…" : "Predict score";
}

function showScore(score) {
  staleNote.hidden = true;
  setState("success");
  document.getElementById("score-value").textContent = score.toFixed(2);
  const percent = Math.min(Math.max(score, 0), 10) * 10;
  requestAnimationFrame(() => { document.getElementById("meter-fill").style.width = `${percent}%`; });
}

function showError(title, message, details = []) {
  setState("error");
  document.getElementById("error-title").textContent = title;
  document.getElementById("error-message").textContent = message;
  const items = details.map(({ field, message: text }) => {
    const known = ALL_FIELDS.includes(field);
    if (known) showFieldError(field, text);
    const li = document.createElement("li");
    li.textContent = `${known ? getLabel(field) : "Request"}: ${text}`;
    return li;
  });
  document.getElementById("error-list").replaceChildren(...items);
}

function revealResult() {
  resultCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ---------- Events ---------- */
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (activeRequest || !validateForm()) return;

  const countryInput = getControl("country");
  countryInput.value = normalizeCountry(countryInput.value.trim());

  const controller = new AbortController();
  activeRequest = controller;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);
  const payload = buildPayload();

  setState("loading");
  revealResult();

  try {
    const score = await requestPrediction(payload, controller.signal);
    if (activeRequest !== controller) return;
    showScore(score);
    // Flag the score if the form was edited while we were waiting.
    staleNote.hidden = JSON.stringify(payload) === JSON.stringify(buildPayload());
  } catch (error) {
    if (activeRequest !== controller) return; // the form was cleared
    if (error instanceof ApiError) showError(error.title, error.message, error.details);
    else if (timedOut) showError("Request timed out", "The API did not answer within 15 seconds. Try again.");
    else showError("Can't reach the API", "Make sure the server is running (uvicorn main:app --reload) at http://127.0.0.1:8000, then try again.");
  } finally {
    clearTimeout(timer);
    if (activeRequest === controller) activeRequest = null;
  }
});

function onEdit(event) {
  const { name } = event.target;
  if (event.target.closest(".field.invalid")) showFieldError(name, validateField(name));
  if (resultCard.dataset.state === "success") staleNote.hidden = false;
  updateDayBar();
}
form.addEventListener("input", onEdit);
form.addEventListener("change", onEdit);

form.addEventListener("reset", () => {
  activeRequest?.abort();
  activeRequest = null;
  ALL_FIELDS.forEach((name) => showFieldError(name, ""));
  document.getElementById("meter-fill").style.width = "0";
  setState("empty");
  setTimeout(updateDayBar); // values are cleared after this event
});

updateDayBar();
