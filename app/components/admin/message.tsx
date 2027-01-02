"use client";

import { useState } from "react";
import { toast } from "@/components/arena/toast";
import { adminCall, Section, SmallButton } from "@/components/admin/common";
import {
  MESSAGE_BODY_MAX,
  MESSAGE_TITLE_MAX,
  type MessageReport,
} from "@/lib/admin-message";

const FIELD = "mt-1 block w-full rounded-lg border border-line bg-bg px-2";

/** Nachricht an alle als Push (KONZEPT 11). Gesendet wird erst beim zweiten Tipp. */
export function MessageAll() {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [step, setStep] = useState<"edit" | "confirm" | "sending">("edit");
  const [report, setReport] = useState<MessageReport | null>(null);

  async function send() {
    if (step === "edit") return setStep("confirm");
    setStep("sending");
    const r = await adminCall<MessageReport>("/api/admin/message", "POST", {
      title,
      body,
    });
    setStep("edit");
    if (!r) return;
    setReport(r);
    setTitle("");
    setBody("");
    if (r.reached.length > 0) toast.success("Nachricht gesendet.");
  }

  return (
    <Section id="nachricht" title="Nachricht an alle">
      <p className="mb-3 text-sm text-muted">
        Geht als Push an alle Manager, die Push eingeschaltet haben, auch an
        dich. Ein Tipp darauf öffnet die Aufstellung.
      </p>
      <div className="space-y-3 text-sm">
        <label className="block">
          <span className="text-muted">Titel</span>
          <input
            value={title}
            maxLength={MESSAGE_TITLE_MAX}
            onChange={(e) => {
              setTitle(e.target.value);
              setStep("edit");
            }}
            className={`${FIELD} h-9`}
          />
        </label>
        <label className="block">
          <span className="text-muted">
            Text (noch {MESSAGE_BODY_MAX - body.length} Zeichen)
          </span>
          <textarea
            value={body}
            rows={4}
            maxLength={MESSAGE_BODY_MAX}
            onChange={(e) => {
              setBody(e.target.value);
              setStep("edit");
            }}
            className={`${FIELD} py-1.5`}
          />
        </label>
        <SmallButton
          variant="primary"
          disabled={step === "sending" || !title.trim() || !body.trim()}
          onClick={send}
        >
          {step === "edit" ? "Senden" : "Wirklich an alle senden?"}
        </SmallButton>
      </div>
      {report ? (
        <output className="mt-3 block space-y-1 text-sm">
          <span className="block">
            {report.reached.length > 0
              ? `Erreicht: ${report.reached.join(", ")}`
              : "Niemand wurde erreicht."}
          </span>
          {report.missed.length > 0 ? (
            <span className="block text-muted">
              Nicht erreicht (kein Push oder Fehler): {report.missed.join(", ")}
            </span>
          ) : null}
        </output>
      ) : null}
    </Section>
  );
}
