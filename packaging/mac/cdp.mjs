// For ci-test.sh only: reaches the desktop app's page over the browser's debugging
// protocol, because its web server answers nobody without the app's secret key.
//   node cdp.mjs <port> eval   <JavaScript on standard input>   prints the value as JSON
//   node cdp.mjs <port> picture <file.png>
import { writeFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const [port, action, file] = process.argv.slice(2);
const stop = (why) => {
  console.error(why);
  process.exit(1);
};
setTimeout(() => stop("The page did not answer in time."), 60_000);

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json().catch((error) => stop(error.message));
// Not the start page, which is a file.
const isApp = (target) => target.type === "page" && /^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(target.url);
const page = targets.find(action === "picture" ? (target) => target.type === "page" : isApp);
if (!page) stop(`No page of the app. There is: ${targets.map((t) => `${t.type} ${t.url.slice(0, 60)}`).join(", ") || "nothing"}`);

const request =
  action === "picture"
    ? { method: "Page.captureScreenshot" }
    : { method: "Runtime.evaluate", params: { expression: await text(process.stdin), awaitPromise: true, returnByValue: true } };

const socket = new WebSocket(page.webSocketDebuggerUrl);
socket.addEventListener("error", () => stop("The debugging connection failed."));
socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, ...request })));
socket.addEventListener("message", ({ data }) => {
  const answer = JSON.parse(data);
  if (answer.id !== 1) return;
  const { result, error } = answer;
  if (error || result.exceptionDetails) stop(JSON.stringify(error ?? result.exceptionDetails.exception?.description));
  if (action === "picture") writeFileSync(file, Buffer.from(result.data, "base64"));
  else process.stdout.write(`${JSON.stringify(result.result.value ?? null)}\n`);
  process.exit(0);
});
