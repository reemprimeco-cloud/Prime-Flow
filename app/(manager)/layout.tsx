import { requireAdmin } from "@/lib/auth/guards";
import { isDemoMode } from "@/lib/demo/mode";
import { countNewQuoteRequests } from "@/lib/actions/quote-requests";
import { ManagerShell } from "@/components/manager/manager-shell";

export default async function ManagerLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  const newQuoteRequests = await countNewQuoteRequests();

  return (
    <ManagerShell
      fullName={session.fullName}
      role={session.role}
      showDemoBanner={isDemoMode()}
      initialNewQuoteRequests={newQuoteRequests}
    >
      {children}
    </ManagerShell>
  );
}
