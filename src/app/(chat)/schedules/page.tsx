import { redirect } from "next/navigation";

import { ScheduleList } from "@/components/hermes/schedule-list";
import { profileOwnerUser } from "@/lib/hermes/profile-owner";
import { listScheduleViews } from "@/lib/hermes/schedule-store";

export const metadata = { title: "定期実行" };
export const dynamic = "force-dynamic";

/** チャットから登録した定期実行の管理（#1363）。 */
export default async function SchedulesPage() {
  const user = await profileOwnerUser();
  if (!user) redirect("/");

  return (
    <div className="mobile-tab-pad min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-6 md:px-7">
        <ScheduleList initial={await listScheduleViews(user.id)} />
      </div>
    </div>
  );
}
