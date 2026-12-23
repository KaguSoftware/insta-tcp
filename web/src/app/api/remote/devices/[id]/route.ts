import { relay } from "../../gateway";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: RouteContext<"/api/remote/devices/[id]">) {
  const { id } = await context.params;
  return relay(request, `/devices/${encodeURIComponent(id)}`);
}
