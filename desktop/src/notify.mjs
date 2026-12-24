// What the events mean for the person: when to notify, what the taskbar shows and what
// the tray says.
const WORKING = ["queued", "downloading", "transcribing"];

const isWorking = (job) => WORKING.includes(job.status);
const nameOf = (job) => job.title || job.author || "Your transcript";
const short = (text) => (text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text);
// The pictures and videos of one post become several jobs.
const groupOf = (job) => (job.url && job.itemCount > 1 ? job.url : job.id);

function notice(finished) {
  const done = finished.filter((job) => job.status === "done");
  const failed = finished.filter((job) => job.status === "error");
  const [first] = done.length ? done : failed;
  const rest = done.length ? done.length - 1 : failed.length - 1;
  const parts = [short(nameOf(first)) + (rest > 0 ? ` and ${rest} more` : "")];
  if (done.length && failed.length) parts.push(`${failed.length} could not be transcribed.`);
  if (!done.length && first.error?.message) parts.push(first.error.message);
  return {
    jobId: first.id,
    title: done.length ? "Transcript ready" : "Transcription failed",
    body: parts.join("\n"),
  };
}

export function createTracker() {
  const jobs = new Map();
  const finished = new Map(); // group -> ids that finished and have not been told
  let seen = false;

  function update(job) {
    const before = jobs.get(job.id);
    jobs.set(job.id, job);
    if (!before || !isWorking(before) || (job.status !== "done" && job.status !== "error")) return;
    const group = groupOf(job);
    if (!finished.has(group)) finished.set(group, new Set());
    finished.get(group).add(job.id);
  }

  /** The groups with nothing left to do, each as one notification. */
  function flush() {
    const out = [];
    for (const [group, ids] of finished) {
      if ([...jobs.values()].some((job) => groupOf(job) === group && isWorking(job))) continue;
      finished.delete(group);
      const list = [...ids].map((id) => jobs.get(id)).filter(Boolean);
      if (list.length) out.push(notice(list));
    }
    return out;
  }

  return {
    /** Returns the notifications an event calls for. */
    take(name, data) {
      if (name === "snapshot") {
        // The first one only tells how things stand; later ones may hold missed news.
        if (seen) data.jobs.forEach(update);
        else data.jobs.forEach((job) => jobs.set(job.id, job));
        seen = true;
      } else if (name === "job" && seen) update(data);
      else if (name === "removed") {
        jobs.delete(data.id);
        finished.forEach((ids) => ids.delete(data.id));
      } else return [];
      return flush();
    },

    /** For setProgressBar: -1 none, 0..1, or 2 for busy without a number. */
    progress() {
      const current = active();
      if (current) return current.progress ?? 2;
      return [...jobs.values()].some((job) => job.status === "queued") ? 2 : -1;
    },

    tooltip() {
      const current = active();
      const waiting = [...jobs.values()].filter((job) => job.status === "queued").length;
      const parts = [];
      if (current) {
        const percent = current.progress === null ? "" : ` ${Math.round(current.progress * 100)}%`;
        parts.push(current.what + percent);
      }
      if (waiting) parts.push(`${waiting} waiting`);
      return parts.length ? `insa-url: ${parts.join(", ")}` : "insa-url";
    },
  };

  function active() {
    for (const job of jobs.values()) {
      if (job.status === "transcribing") {
        return { what: job.slides ? "reading slides" : "transcribing", progress: job.progress };
      }
      if (job.status === "downloading") return { what: "getting a post", progress: null };
      if (job.translation === "running") return { what: "translating", progress: job.translationProgress };
    }
    return null;
  }
}
