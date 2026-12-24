import { relay } from "./relay";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => relay(request, "/update");
export const PUT = (request: Request) => relay(request, "/update");
