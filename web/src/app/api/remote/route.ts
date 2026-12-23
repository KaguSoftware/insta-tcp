import { relay } from "./gateway";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => relay(request, "/remote");
export const PUT = (request: Request) => relay(request, "/remote");
