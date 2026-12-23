import { LoginForm } from "@/components/auth/AuthForms";
import { safeNext } from "@/lib/safe-redirect";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  const { next, reset } = await searchParams;
  return <LoginForm next={safeNext(next)} resetDone={reset === "1"} />;
}
