"use client";

import { useAnimate, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { Mascot } from "@/components/mascot";
import { postLinks } from "@/lib/format";
import { set } from "@/lib/store";
import { NEW } from "../shared/nav";
import { useStore } from "../shared/useStore";
import { LinkField } from "./LinkField";
import { InProgress, Steps } from "./Sections";

export function Home() {
  const reduced = useReducedMotion();
  const [cat, animate] = useAnimate<HTMLDivElement>();
  // The cat pounces on each new link. The only thing that bounces.
  const pounce = () => {
    if (!reduced) void animate(cat.current, { y: [0, -18, 0], scaleY: [1, 1.06, 1] }, { type: "spring", bounce: 0.45, duration: 0.55 });
  };
  const draft = useStore((s) => s.draft);
  const notice = useStore((s) => s.notice);
  const adding = useStore((s) => s.adding);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);

  // A link in the address only fills the field: any page can point here, so nothing is added by itself.
  useEffect(() => {
    const link = new URLSearchParams(location.search).get("link");
    if (!link) return;
    set({ draft: postLinks(link)[0] ?? link.slice(0, 2000), notice: null });
    history.replaceState(history.state, "", NEW);
  }, []);

  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-[clamp(1rem,4svh,4rem)] pb-24 sm:pt-[clamp(2rem,10svh,7rem)] lg:pt-[clamp(4rem,20svh,13rem)]">
      <title>New transcript</title>
      <h1 className="sr-only">Turn videos and carousels into text</h1>
      <div ref={cat} className="relative z-10 mr-32 ml-auto w-fit origin-bottom sm:mr-[10.5rem]">
        <Mascot
          state={adding || sending ? "fetching" : notice ? "error" : "idle"}
          attentive={focused || Boolean(draft)}
          size={104}
          tail="hang"
          className="block"
        />
      </div>
      <LinkField full onFocusChange={setFocused} onBusyChange={setSending} onSend={pounce} />

      <div className="*:mt-10 [&>*:first-child]:mt-0">
        <InProgress />
        <Steps files />
      </div>
    </main>
  );
}
