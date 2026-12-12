import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

const GOOGLE_SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL || "";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const service = createServiceClient();
    const { data: profile } = await service.from("profiles").select("role").eq("id", user.id).single();
    if (profile?.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    if (!GOOGLE_SCRIPT_URL) {
      return NextResponse.json({ error: "GOOGLE_SCRIPT_URL is not configured on the server" }, { status: 500 });
    }

    const { groupId, moduleId } = await req.json() as { groupId: string; moduleId: string };
    if (!groupId || !moduleId) return NextResponse.json({ error: "Missing groupId or moduleId" }, { status: 400 });

    const [{ data: mod }, { data: members }] = await Promise.all([
      service.from("modules").select("order_number, title_he").eq("id", moduleId).single(),
      service.from("profiles").select("name, email").eq("group_id", groupId).eq("role", "student"),
    ]);

    if (!members || members.length === 0) {
      return NextResponse.json({ sent: 0, errors: [] });
    }

    const moduleTitle = mod ? `מפגש ${mod.order_number}: ${mod.title_he}` : "מפגש";
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    let sent = 0;
    const errors: string[] = [];

    for (const member of members) {
      try {
        const res = await fetch(GOOGLE_SCRIPT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "recording",
            to: member.email,
            name: member.name || "",
            moduleTitle,
            appUrl,
          }),
        });
        const data = await res.json();
        if (data.success) {
          sent++;
        } else {
          errors.push(`${member.email}: ${data.error || "unknown error"}`);
        }
      } catch (e) {
        errors.push(`${member.email}: ${e instanceof Error ? e.message : "unknown error"}`);
      }
    }

    return NextResponse.json({ sent, errors });
  } catch (err) {
    console.error("Notify recording error:", err);
    return NextResponse.json({ error: "Failed to send notifications" }, { status: 500 });
  }
}
