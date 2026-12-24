// Shows what the main process says is happening.
const [message, hint, progress, retry] = ["message", "hint", "progress", "retry"].map((id) => document.getElementById(id));

const theme = new URLSearchParams(location.search).get("theme");
document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";

function show(state) {
  message.textContent = state.message;
  hint.textContent = state.hint ?? "";
  hint.hidden = !state.hint;
  progress.hidden = state.step === undefined;
  if (state.step !== undefined) progress.value = state.step;
  retry.hidden = !state.failed;
  if (state.failed) retry.focus();
}

retry.addEventListener("click", () => window.insaStart.retry());
window.insaStart.onState(show);
window.insaStart.state().then(show);
