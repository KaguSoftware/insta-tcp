import { Library } from "@/features/library/Library";

export default async function Page({ params }: PageProps<"/f/[id]">) {
  const { id } = await params;
  return <Library key={id} folderId={id} />;
}
