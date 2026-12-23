import { relay } from "../gateway";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => relay(request, "/code");
