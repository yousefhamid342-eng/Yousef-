import { redirect } from 'next/navigation';
import { currentSession, userCount } from '@/lib/server/auth';
import { LoginForm } from './login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const count = await userCount().catch(() => 0);
  if (count > 0) {
    const session = await currentSession();
    if (session) redirect('/');
  }
  return <LoginForm setupRequired={count === 0} />;
}
