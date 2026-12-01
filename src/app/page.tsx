import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { homePathFor } from "@/lib/authz";

export default async function RootPage() {
  const user = await requireUser();
  redirect(homePathFor(user.role));
}
