import { FilesPageClient } from './files-page-client';

export const dynamic = 'force-dynamic';

export default async function FilesPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const params = await searchParams;
  return <FilesPageClient initialNew={params.new === '1'} />;
}
