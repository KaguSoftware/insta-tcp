"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Button, Loader, useToast } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import { useStore } from "../shared/useStore";
import { copyText } from "../transcript/clipboard";

/** One thing to type into Shortcuts, with a button so nobody has to. */
function Value({ name, value, waiting, lines = 1 }: { name: string; value: string | null; waiting?: string; lines?: 1 | 2 }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState<string | null>(null);

  const copy = () => {
    if (!value) return;
    copyText(value).then(
      () => setCopied(value),
      () => toast({ title: "That could not be copied.", description: "Press and hold the text to select it.", tone: "danger" }),
    );
  };

  return (
    <div className="mt-2 flex items-center gap-3 rounded-control bg-fill py-2 pr-2 pl-3">
      <p className="min-w-0 flex-1 text-sm">
        <span className="block text-muted">{name}</span>
        {/* A token is long: its lines are kept free so that it moves nothing when it comes. */}
        <span className={`block select-all [overflow-wrap:anywhere] ${lines === 2 ? "min-h-[3lh]" : "min-h-[1lh]"} ${value ? "" : "text-muted select-none"}`}>{value ?? waiting}</span>
      </p>
      <Button icon={value && copied === value ? "check" : "copy"} variant="quiet" aria-label={`Copy ${name.toLowerCase()}`} disabled={!value} onClick={copy}>
        Copy
      </Button>
      <span role="status" className="sr-only">
        {value && copied === value ? "Copied" : ""}
      </span>
    </div>
  );
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-1 border-t border-line py-4 first:border-t-0">
      <span aria-hidden className="text-muted tabular-nums">
        {n}.
      </span>
      <div>{children}</div>
    </li>
  );
}

/** A word as it is written on the iPhone. */
const Word = ({ children }: { children: ReactNode }) => <strong className="font-[650]">{children}</strong>;

function Steps() {
  const { toast } = useToast();
  const [share, setShare] = useState<{ enabled: boolean; url: string } | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let live = true;
    api.phoneShare().then(
      (next) => {
        if (live) setShare(next);
      },
      (cause) => {
        const { message, hint } = toApiError(cause);
        if (live) setProblem(`${message} ${hint}`);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const make = async () => {
    setBusy(true);
    try {
      const next = await api.newPhoneShare();
      setToken(next.token);
      setShare({ enabled: true, url: next.url });
    } catch (cause) {
      const { message, hint } = toApiError(cause);
      toast({ title: message, description: hint, tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  if (problem) {
    return (
      <p role="alert" className="mt-5 text-danger">
        {problem}
      </p>
    );
  }
  if (!share) return <Loader label="Loading" />;

  return (
    <ol className="mt-5">
      <Step n={1}>
        <p>
          Open the <Word>Shortcuts</Word> app and tap <Word>+</Word> to make a new shortcut. Tap its name at the top, choose <Word>Rename</Word> and call it:
        </p>
        <Value name="Name" value="insa-url" />
      </Step>
      <Step n={2}>
        <p>
          Tap the <Word>i</Word> button and turn on <Word>Show in Share Sheet</Word>. In the line that appears at the top, <Word>Receive … from Share Sheet</Word>, tap the list of types and leave
          only <Word>URLs</Word> and <Word>Text</Word>.
        </p>
      </Step>
      <Step n={3}>
        <p>
          Add the action <Word>Get Contents of URL</Word>, tap <Word>URL</Word> and enter:
        </p>
        <Value name="Address" value={share.url} />
      </Step>
      <Step n={4}>
        <p>
          Tap the arrow on that action to show more, and set <Word>Method</Word> to <Word>POST</Word>.
        </p>
      </Step>
      <Step n={5}>
        <p>
          Under <Word>Headers</Word>, tap <Word>Add new header</Word> and fill in its two boxes.
        </p>
        <Value name="Key" value="Authorization" />
        <Value name="Text" lines={2} value={token ? `Bearer ${token}` : null} waiting={share.enabled ? "Shown only once. Make a new token to see one." : "Make a token to see it."} />
        <div className="mt-3">
          <Button icon="retry" variant={token ? "secondary" : "primary"} loading={busy} onClick={() => void make()}>
            {share.enabled ? "Make a new token" : "Make a token"}
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted">A token can only add links. A new one stops the old one, so an existing shortcut needs the new text.</p>
      </Step>
      <Step n={6}>
        <p>
          Set <Word>Request Body</Word> to <Word>JSON</Word>, tap <Word>Add new field</Word> and choose <Word>Text</Word>. Enter this key, and for its text choose <Word>Shortcut Input</Word>.
        </p>
        <Value name="Field key" value="url" />
      </Step>
      <Step n={7}>
        <p>
          Add the action <Word>Show Notification</Word>. Replace its text with the variable <Word>Contents of URL</Word>, then tap <Word>Done</Word>.
        </p>
      </Step>
      <Step n={8}>
        <p>
          In Instagram, open a reel, tap Share, then <Word>Share to</Word>, and choose <Word>insa-url</Word>. The first time, iPhone asks whether the shortcut may connect. Tap <Word>Allow</Word>.
        </p>
      </Step>
    </ol>
  );
}

export function ShareGuide() {
  const remote = useStore((s) => s.remote);
  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-8 pb-24 lg:pt-16">
      <title>Send from Instagram</title>
      <h1 data-fallback tabIndex={-1} className="text-2xl outline-none focus-visible:outline-none">
        Send from Instagram
      </h1>
      {remote === "yes" ? (
        <p className="mt-4 text-muted">
          This is set up on the phone. Pair your iPhone, open insa-url on it, and choose Send from Instagram in the menu.
        </p>
      ) : (
        <>
          <p className="mt-4 text-muted">
            Put insa-url in your iPhone&rsquo;s Share menu, with Apple&rsquo;s Shortcuts app. Your computer must be on, with insa-url open and phone access on, and the iPhone on the same Wi-Fi
            or Tailscale. If the computer&rsquo;s address changes, put the new one in the shortcut.
          </p>
          {remote === "no" ? <Steps /> : <Loader label="Loading" />}
        </>
      )}
    </main>
  );
}
