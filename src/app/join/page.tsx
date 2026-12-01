import { redirect } from 'next/navigation';
import { currentSession, signupOpen } from '@/lib/server/auth';
import { JoinForm } from './join-form';

export const dynamic = 'force-dynamic';

/**
 * The shared join link. Anyone with it can create their own account; the
 * primary account is untouched and keeps its own PIN.
 */
export default async function JoinPage() {
  const session = await currentSession().catch(() => null);
  if (session) redirect('/');
  const open = await signupOpen().catch(() => false);
  return <JoinForm open={open} />;
}
