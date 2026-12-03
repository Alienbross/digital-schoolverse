// Bus pickup and drop-off alerts (migration 0038).
//
// The driver assistant marks each bus pupil picked up in the
// morning and dropped in the afternoon, from a checklist. Each
// mark writes one in-portal notification row per linked parent
// (kind 'bus') through the notify_recipients RPC (migration 0027)
// and the parent_profile_ids_for_student RPC (migration 0029).
// In-portal only - no SMS and no WhatsApp, ever.

import { supabase } from "@/lib/supabase";
import { todayStr } from "@/lib/roles";

export type BusDirection = "Morning" | "Afternoon";

/** Get or create today's trip row for one direction. */
export async function ensureBusTrip(
  schoolId: string,
  date: string,
  direction: BusDirection,
  recordedBy: string | null,
): Promise<{ ok: boolean; tripId?: string; error?: string }> {
  const { data, error } = await supabase
    .from("bus_trips")
    .upsert(
      { school_id: schoolId, trip_date: date, direction, recorded_by: recordedBy },
      { onConflict: "school_id,trip_date,direction" },
    )
    .select("id")
    .single();
  if (error || !data) return { ok: false, error: error?.message ?? "Could not open the trip." };
  return { ok: true, tripId: (data as { id: string }).id };
}

/** Mark one pupil picked up / dropped, then alert their linked
 *  parents in-portal. A failed alert never undoes the mark. */
export async function markBusPupil(args: {
  schoolId: string;
  tripId: string;
  studentId: string;
  pupilName: string;
  direction: BusDirection;
  markedBy: string | null;
}): Promise<{ ok: boolean; notified: number; error?: string }> {
  const status = args.direction === "Morning" ? "Picked up" : "Dropped";
  const { error } = await supabase.from("bus_marks").upsert(
    {
      trip_id: args.tripId,
      school_id: args.schoolId,
      student_id: args.studentId,
      status,
      marked_by: args.markedBy,
      marked_at: new Date().toISOString(),
    },
    { onConflict: "trip_id,student_id" },
  );
  if (error) return { ok: false, notified: 0, error: error.message };

  let notified = 0;
  let noteError: string | undefined;
  try {
    const { data: recipientRows, error: recipientError } = await supabase.rpc(
      "parent_profile_ids_for_student",
      { p_student_id: args.studentId },
    );
    if (recipientError) {
      noteError = recipientError.message;
    } else {
      const recipientIds = ((recipientRows as string[] | null) ?? []).filter(Boolean);
      if (recipientIds.length > 0) {
        const title =
          args.direction === "Morning"
            ? `Bus pickup: ${args.pupilName}`
            : `Bus drop-off: ${args.pupilName}`;
        const body =
          args.direction === "Morning"
            ? `${args.pupilName} was picked up on the school bus this morning (${todayStr()}).`
            : `${args.pupilName} was dropped off by the school bus this afternoon (${todayStr()}).`;
        const { data: nCount, error: noteError2 } = await supabase.rpc("notify_recipients", {
          p_school_id: args.schoolId,
          p_recipient_ids: recipientIds,
          p_kind: "bus",
          p_title: title,
          p_body: body,
          p_link: "/bus",
        });
        if (noteError2) noteError = noteError2.message;
        else notified = typeof nCount === "number" ? nCount : recipientIds.length;
      }
    }
  } catch (e) {
    noteError = e instanceof Error ? e.message : "unknown error";
  }
  return {
    ok: true,
    notified,
    error: noteError
      ? `Marked ${status.toLowerCase()}, but the parent alert could not be written in-portal: ${noteError}`
      : undefined,
  };
}
