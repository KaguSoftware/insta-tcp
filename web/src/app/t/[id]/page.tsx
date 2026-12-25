import { ViewTransition } from "react";
import { TranscriptScreen } from "@/features/transcript/TranscriptScreen";

// Alt and an arrow moves through the library; the page slides that way.
const slide = (way: "enter" | "exit") => ({
  "nav-next": `${way}-next`,
  "nav-prev": `${way}-prev`,
  default: "none",
});

export default async function Page({ params, searchParams }: PageProps<"/t/[id]">) {
  const { id } = await params;
  // A highlight to open the page at, from the list of them.
  const { h } = await searchParams;
  return (
    <ViewTransition key={id} enter={slide("enter")} exit={slide("exit")} default="none">
      <div>
        <TranscriptScreen id={id} focus={typeof h === "string" ? h : undefined} />
      </div>
    </ViewTransition>
  );
}
