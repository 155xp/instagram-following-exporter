const form = document.querySelector("#form");
const handleInput = document.querySelector("#handle");
const maxResultsInput = document.querySelector("#maxResults");
const startButton = document.querySelector("#start");
const statusTitle = document.querySelector("#statusTitle");
const message = document.querySelector("#message");

function normalizeHandle(value) {
  const handle = String(value || "")
    .trim()
    .replace(/^@/, "")
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
    .split(/[/?#]/)[0]
    .toLowerCase();

  if (!/^[a-z0-9._]{1,30}$/.test(handle)) {
    throw new Error("Enter a valid Instagram handle.");
  }
  return handle;
}

function setStatus(title, text, isError = false) {
  statusTitle.textContent = title;
  statusTitle.classList.toggle("error", isError);
  message.textContent = text;
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    throw new Error("No active tab found.");
  }
  return tab;
}

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

chrome.runtime.onMessage.addListener((payload) => {
  if (payload?.type === "job-progress") {
    renderJob(payload.job);
  }
});

function renderJob(job) {
  const isError = job.status === "error";
  const title = isError
    ? "Error"
    : job.status === "complete"
      ? "Complete"
      : job.status === "downloading"
        ? "Downloading"
        : "Running";

  setStatus(title, job.message || "Working...", isError);
  startButton.disabled = ["queued", "running", "downloading"].includes(job.status);
}

document.addEventListener("DOMContentLoaded", async () => {
  try {
    const tab = await getActiveTab();
    const match = tab.url?.match(/^https:\/\/www\.instagram\.com\/([^/?#]+)\/?/i);
    if (match && !["accounts", "direct", "explore", "p", "reel", "stories"].includes(match[1])) {
      handleInput.value = match[1];
    }
  } catch {
    // Leave the input blank.
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  startButton.disabled = true;

  try {
    const handle = normalizeHandle(handleInput.value);
    const maxResults = Math.max(0, Number.parseInt(maxResultsInput.value, 10) || 0);
    const mode = new FormData(form).get("mode") || "following";
    setStatus("Starting", "Using your Instagram cookies in the background...");
    const response = await sendMessage({
      type: "start-export",
      handle,
      mode,
      maxResults
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Could not start export.");
    }

    renderJob(response.job);
  } catch (error) {
    setStatus("Error", error.message, true);
  }
});
