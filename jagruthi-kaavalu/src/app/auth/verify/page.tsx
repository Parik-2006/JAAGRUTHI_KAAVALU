import { VerifyClient } from "@/components/auth/TokenForms";
export default async function Verify({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  return <VerifyClient token={(await searchParams).token ?? ""} />;
}
