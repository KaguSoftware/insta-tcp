import { ViewTransition } from "react";
import { TranscriptScreen } from "@/features/transcript/TranscriptScreen";

// Alt and an arrow moves through the library; the page slides that way.
const slide = (way: "enter" | "exit") => ({
  "nav-next": `${way}-next`,
  "nav-prev": `${way}-prev`,
  default: "none",
});

export default async function Page({ params }: PageProps<"/t/[id]">) {
  const { id } = await params;
  return (
    <ViewTransition key={id} enter={slide("enter")} exit={slide("exit")} default="none">
      <div>
        <TranscriptScreen id={id} />
      </div>
    </ViewTransition>
  );
}
