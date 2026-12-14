import { NextRequest, NextResponse } from "next/server";
import { getAdminUser } from "@/lib/adminAuth";
import { listBookings } from "@/lib/assessments";
import { isCalendarDate } from "@/lib/adminInput";

export async function GET(req: NextRequest) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const date = req.nextUrl.searchParams.get("date")?.trim() || undefined;
  // The day to list is a real calendar day, or it is refused (backlog #83).
  if (date !== undefined && !isCalendarDate(date)) {
    return NextResponse.json({ error: "Enter the date as YYYY-MM-DD." }, { status: 400 });
  }
  const bookings = await listBookings({ date });
  return NextResponse.json({ bookings });
}
