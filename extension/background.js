const jobs = new Map();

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

function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function toCsv(rows) {
  const lines = [["username", "profileUrl"]];
  for (const row of rows) {
    lines.push([row.username, row.profileUrl]);
  }
  return lines.map((line) => line.map(csvEscape).join(",")).join("\n");
}

function normalizeMode(value) {
  if (value === "followers" || value === "following") {
    return value;
  }
  throw new Error("Choose followers or following.");
}

async function getCookie(name) {
  const cookie = await chrome.cookies.get({
    url: "https://www.instagram.com/",
    name
  });
  return cookie?.value || "";
}

async function instagramFetch(path) {
  const csrfToken = await getCookie("csrftoken");
  const response = await fetch(`https://www.instagram.com${path}`, {
    credentials: "include",
    headers: {
      "accept": "*/*",
      "x-asbd-id": "129477",
      "x-csrftoken": csrfToken,
      "x-ig-app-id": "936619743392459",
      "x-requested-with": "XMLHttpRequest"
    }
  });

  if (!response.ok) {
    throw new Error(`Instagram returned ${response.status}. Make sure you are logged in on instagram.com.`);
  }
  return response.json();
}

function normalizeApiUser(user) {
  const username = user?.username;
  if (!username || !/^[A-Za-z0-9._]{1,30}$/.test(username)) {
    return null;
  }
  return {
    username,
    profileUrl: `https://www.instagram.com/${username}/`
  };
}

function updateJob(job, patch) {
  Object.assign(job, patch);
  chrome.runtime.sendMessage({
    type: "job-progress",
    job
  }).catch(() => {});
}

async function downloadCsv(job) {
  const csv = toCsv(job.rows);
  const url = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
  await chrome.downloads.download({
    url,
    filename: `${job.handle}-${job.mode}.csv`,
    saveAs: true
  });
}

async function runJob(job) {
  try {
    updateJob(job, {
      status: "running",
      message: "Looking up profile id...",
      current: 0,
      total: null
    });

    const profileData = await instagramFetch(`/api/v1/users/web_profile_info/?username=${encodeURIComponent(job.handle)}`);
    const user = profileData?.data?.user;
    if (!user?.id) {
      throw new Error("Could not read that Instagram profile.");
    }

    job.total = job.mode === "followers"
      ? user.edge_followed_by?.count ?? user.follower_count ?? null
      : user.edge_follow?.count ?? user.following_count ?? null;
    const totalLabel = job.total === null || job.total === undefined ? "?" : Number(job.total).toLocaleString();
    const limit = job.maxResults > 0 ? job.maxResults : Number.POSITIVE_INFINITY;
    const seen = new Map();
    let maxId = "";
    const endpoint = job.mode === "followers" ? "followers" : "following";

    while (seen.size < limit) {
      const path = `/api/v1/friendships/${user.id}/${endpoint}/?count=50${maxId ? `&max_id=${encodeURIComponent(maxId)}` : ""}`;
      const data = await instagramFetch(path);
      const users = Array.isArray(data?.users) ? data.users : [];

      for (const apiUser of users) {
        const normalized = normalizeApiUser(apiUser);
        if (normalized && !seen.has(normalized.username)) {
          seen.set(normalized.username, normalized);
        }
        if (seen.size >= limit) {
          break;
        }
      }

      job.rows = [...seen.values()];
      updateJob(job, {
        current: job.rows.length,
        message: `Collected ${job.rows.length.toLocaleString()} / ${totalLabel} accounts...`
      });

      maxId = data?.next_max_id || "";
      if (!maxId || users.length === 0) {
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 750));
    }

    if (job.rows.length === 0) {
      throw new Error(`No ${job.mode} accounts were returned. The account may be private, unavailable, or Instagram limited the request.`);
    }

    updateJob(job, {
      status: "downloading",
      message: `Collected ${job.rows.length.toLocaleString()} / ${totalLabel}. Creating CSV...`
    });
    await downloadCsv(job);

    updateJob(job, {
      status: "complete",
      current: job.rows.length,
      message: `Downloaded ${job.rows.length.toLocaleString()} / ${totalLabel} accounts.`
    });
  } catch (error) {
    updateJob(job, {
      status: "error",
      error: error.message,
      message: error.message
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "start-export") {
    try {
      const handle = normalizeHandle(message.handle);
      const mode = normalizeMode(message.mode || "following");
      const maxResults = Math.max(0, Number.parseInt(message.maxResults, 10) || 0);
      const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const job = {
        id,
        handle,
        mode,
        maxResults,
        status: "queued",
        current: 0,
        total: null,
        rows: [],
        message: "Queued",
        error: null
      };
      jobs.set(id, job);
      runJob(job);
      sendResponse({ ok: true, job });
    } catch (error) {
      sendResponse({ ok: false, error: error.message });
    }
    return true;
  }

  if (message?.type === "get-job") {
    const job = jobs.get(message.id);
    sendResponse({ ok: Boolean(job), job });
    return true;
  }

  return false;
});
