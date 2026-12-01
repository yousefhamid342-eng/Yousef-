import { redirect } from 'next/navigation';
import { currentSession, userCount } from '@/lib/server/auth';
import { AppShell } from '@/components/app-shell';

export const dynamic = 'force-dynamic';

export default async function ProtectedLayout({ children }: { children: React.ReactNode }) {
  const count = await userCount().catch(() => 0);
  if (count === 0) redirect('/login');
  const session = await currentSession();
  if (!session) redirect('/login');
  return <AppShell initialUser={session.user}>{children}</AppShell>;
}
