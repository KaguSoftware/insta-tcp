import { relay } from "../relay";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => relay(request, "/update/install");
