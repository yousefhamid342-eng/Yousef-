import { FileWorkspace } from './file-workspace';

export const dynamic = 'force-dynamic';

export default async function FilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ add?: string; pay?: string; edit?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  return <FileWorkspace fileId={id} add={sp.add} pay={sp.pay} edit={sp.edit === '1'} />;
}
