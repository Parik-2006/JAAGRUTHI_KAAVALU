import { ResetForm } from "@/components/auth/TokenForms";
export default async function Reset({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  return <ResetForm token={(await searchParams).token ?? ""} />;
}
