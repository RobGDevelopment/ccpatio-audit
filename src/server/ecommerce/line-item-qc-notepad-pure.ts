/**
 * Line-Item QC Notepad — pure helpers safe for Client Components.
 * No DB / network / ledger I/O.
 */

export const QC_NOTEPAD_PANEL = "line_item_qc" as const;

export type QcNoteStatus = "open" | "resolved";

export type LineItemQcNote = {
  id: string;
  globalSku: string | null;
  body: string;
  authorEmail: string;
  authorLabel: string;
  status: QcNoteStatus;
  createdAt: string;
  updatedAt: string;
};

export const QC_OPEN_COUNT_ATTR = "qc_open_count" as const;

/** Map staff_notes.status → QC Open/Resolved. */
export function staffStatusToQc(status: string | null | undefined): QcNoteStatus {
  const s = (status ?? "").trim().toLowerCase();
  if (s === "completed") return "resolved";
  return "open";
}

export function qcStatusToStaff(status: QcNoteStatus): "pending" | "completed" {
  return status === "resolved" ? "completed" : "pending";
}

export function isQcNotepadPanel(panel: string | null | undefined): boolean {
  return (panel ?? "").trim() === QC_NOTEPAD_PANEL;
}

/** Pure: count open notes from a note list. */
export function countOpenQcNotes(notes: ReadonlyArray<{ status: QcNoteStatus }>): number {
  return notes.filter((n) => n.status === "open").length;
}

/** Pure: does this attributes blob advertise open QC notes? */
export function attributesHaveOpenQcNotes(
  attributes: Record<string, unknown> | null | undefined,
): boolean {
  const n = attributes?.[QC_OPEN_COUNT_ATTR];
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}
