import { OfficeShell } from "@/components/shell/office-shell";
import { requireOfficeUser } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/authz";
import { OFFICE_NAV, visibleNav } from "@/lib/nav";
import { getCompanyName } from "@/lib/settings";
import { logoutAction } from "@/modules/auth/actions";

export default async function OfficeLayout({ children }: { children: React.ReactNode }) {
  const user = await requireOfficeUser();
  const companyName = await getCompanyName();
  return (
    <OfficeShell
      companyName={companyName}
      user={{ name: user.name, roleLabel: ROLE_LABELS[user.role], departmentName: user.departmentName }}
      nav={visibleNav(OFFICE_NAV, user)}
      logoutAction={logoutAction}
    >
      {children}
    </OfficeShell>
  );
}
