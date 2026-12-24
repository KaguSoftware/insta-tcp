import Link from "next/link";
import { NEW } from "@/features/shared/nav";
import { StateMessage } from "@/features/shared/StateMessage";

export default function NotFound() {
  return (
    <main className="mx-auto w-full max-w-[40rem] px-5 pt-24 pb-24">
      <title>Not found | insa-url</title>
      <h1 className="sr-only">Not found</h1>
      <StateMessage state="asleep" title="There is nothing at this address.">
        <Link
          href={NEW}
          className="inline-flex h-11 items-center rounded-control bg-action px-4 font-medium text-on-action transition-transform duration-100 hover:opacity-85 active:scale-[0.97]"
        >
          New transcript
        </Link>
      </StateMessage>
    </main>
  );
}
