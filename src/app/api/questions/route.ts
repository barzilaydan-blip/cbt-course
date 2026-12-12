import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

const GOOGLE_SCRIPT_URL = process.env.GOOGLE_SCRIPT_URL || "";

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const { groupId, type, content, visibility } = body;

  if (!type || !content?.trim()) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }

  const service = createServiceClient();

  if (visibility === "group" && groupId) {
    // Post to group chat as a formatted message
    const typeLabel = type === "professional" ? "🧠 שאלה מקצועית" : "⚙️ שאלה טכנית";
    const { error } = await service.from("messages").insert({
      user_id: user.id,
      group_id: groupId,
      content: `${typeLabel}:\n${content.trim()}`,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  } else {
    // Save as private question
    const { error } = await service.from("questions").insert({
      user_id: user.id,
      group_id: groupId ?? null,
      type,
      content: content.trim(),
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}

// Get questions — admin gets all, student gets own
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const service = createServiceClient();
  const { data: profile } = await service.from("profiles").select("role").eq("id", user.id).single();

  if (profile?.role === "admin") {
    const { data, error } = await service
      .from("questions")
      .select("*, profiles(name, email)")
      .order("created_at", { ascending: false });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(data);
  }

  // Student: return own questions only
  const { data, error } = await service
    .from("questions")
    .select("id, type, content, status, admin_reply, answered_at, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

// Admin: update question (mark answered + reply)
export async function PATCH(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const service = createServiceClient();
  const { data: profile } = await service.from("profiles").select("role").eq("id", user.id).single();
  if (profile?.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { id, admin_reply, status } = await req.json();
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  const { data: existing } = await service.from("questions").select("status, user_id, content").eq("id", id).single();

  const update: Record<string, unknown> = {};
  if (admin_reply !== undefined) update.admin_reply = admin_reply;
  if (status === "answered") {
    update.status = "answered";
    update.answered_at = new Date().toISOString();
  }
  if (status === "pending" || status === "dismissed") {
    update.status = status;
    update.answered_at = null;
  }

  const { error } = await service.from("questions").update(update).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  let emailSent = false;
  let emailError: string | null = null;

  const becameAnswered = status === "answered" && existing?.status !== "answered";
  if (becameAnswered && existing?.user_id) {
    if (!GOOGLE_SCRIPT_URL) {
      emailError = "GOOGLE_SCRIPT_URL is not configured on the server";
    } else {
      const { data: studentProfile } = await service.from("profiles").select("name, email").eq("id", existing.user_id).single();
      if (!studentProfile?.email) {
        emailError = "Student has no email on file";
      } else {
        try {
          const questionSnippet = (existing.content ?? "").slice(0, 100);
          const res = await fetch(GOOGLE_SCRIPT_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: "lecturer_reply",
              to: studentProfile.email,
              name: studentProfile.name || "",
              questionSnippet,
              appUrl: process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
            }),
          });
          const data = await res.json();
          if (data.success) {
            emailSent = true;
          } else {
            emailError = data.error || "unknown error";
          }
        } catch (e) {
          emailError = e instanceof Error ? e.message : "unknown error";
        }
      }
    }
    if (emailError) console.error("lecturer_reply email failed:", emailError);
  }

  return NextResponse.json({ ok: true, emailSent, emailError });
}
