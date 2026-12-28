import { serve } from "https://deno.land/std@0.224.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "POST 요청만 허용됩니다." }, 405);
  }

  const webhookUrl = Deno.env.get("DISCORD_WEBHOOK_URL") ?? "";
  if (!webhookUrl) {
    return json({ error: "DISCORD_WEBHOOK_URL 시크릿이 설정되지 않았습니다." }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "잘못된 JSON 요청입니다." }, 400);
  }

  // Support both Database Webhook payloads ({ type: 'INSERT', record: {...} })
  // and direct client invocations ({ title, request_type, details, submitter_email }).
  const record = (body.record && typeof body.record === "object" ? body.record : body) as Record<string, unknown>;
  const title = String(record.title ?? "").trim();
  const requestType = String(record.request_type ?? "기타").trim();
  const details = String(record.details ?? "").trim();
  const submitterEmail = String(record.submitter_email ?? "알 수 없음").trim();

  if (!title && !details) {
    return json({ error: "전달할 요청 내용이 없습니다." }, 400);
  }

  const truncatedDetails = details.length > 900 ? `${details.slice(0, 900)}...` : details;

  const discordPayload = {
    username: "YB 스케줄 캘린더 제보 알림",
    embeds: [
      {
        title: `📩 새 요청사항: ${title || "(제목 없음)"}`,
        color: 0x7b202d,
        fields: [
          { name: "유형", value: requestType || "기타", inline: true },
          { name: "작성자", value: submitterEmail || "알 수 없음", inline: true },
          { name: "내용", value: truncatedDetails || "(내용 없음)", inline: false },
        ],
        footer: {
          text: "YB Schedule Calendar · 안내/요청에서 확인 및 처리해 주세요",
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };

  const discordRes = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(discordPayload),
  });

  if (!discordRes.ok) {
    const errorText = await discordRes.text().catch(() => "");
    return json(
      { error: `디스코드 전송 실패 (HTTP ${discordRes.status})`, detail: errorText.slice(0, 300) },
      502,
    );
  }

  return json({ ok: true });
});
