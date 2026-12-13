import { NextRequest, NextResponse } from "next/server";
import { getAdminUser } from "@/lib/adminAuth";
import { getBlockTimes, updateBlock } from "@/lib/assessments";
import { adminId, assessmentBlockRefusal, blockTimesRefusal } from "@/lib/adminInput";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const admin = await getAdminUser();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  try {
    const body = await req.json();
    // Every field, checked on the server (backlog #83).
    const refused = adminId(id) === null ? "Pick the block." : assessmentBlockRefusal(body, { requireAll: false });
    if (refused) {
      return NextResponse.json({ error: refused }, { status: 400 });
    }
    // A start sent alone, or an end sent alone, is weighed against the
    // block's stored other end (backlog #83).
    if ((body.startTime != null) !== (body.endTime != null)) {
      const stored = await getBlockTimes(id);
      if (!stored) return NextResponse.json({ error: "Block not found." }, { status: 404 });
      const outOfOrder = blockTimesRefusal(body, stored);
      if (outOfOrder) return NextResponse.json({ error: outOfOrder }, { status: 400 });
    }
    const result = await updateBlock(id, {
      blockDate: body.blockDate != null ? String(body.blockDate).trim() : undefined,
      startTime: body.startTime != null ? String(body.startTime).trim() : undefined,
      endTime: body.endTime != null ? String(body.endTime).trim() : undefined,
      slotMinutes: body.slotMinutes != null ? Number(body.slotMinutes) : undefined,
      locationLabel:
        body.locationLabel !== undefined
          ? body.locationLabel
            ? String(body.locationLabel).trim()
            : null
          : undefined,
      notes:
        body.notes !== undefined
          ? body.notes
            ? String(body.notes).trim()
            : null
          : undefined,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("Update block error:", err);
    return NextResponse.json({ error: "Failed to update block." }, { status: 500 });
  }
}
