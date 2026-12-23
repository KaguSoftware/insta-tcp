"use client";

import { Button } from "@/components/ui";
import { StateMessage } from "@/features/shared/StateMessage";

export default function Problem({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-24 pb-24">
      <title>Something went wrong | insa-url</title>
      <h1 className="sr-only">Something went wrong</h1>
      <StateMessage state="error" title="This page stopped working." hint="Your transcripts are still on this computer.">
        <Button variant="primary" onClick={() => retry()}>
          Try again
        </Button>
      </StateMessage>
    </main>
  );
}
