import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth";
import { canEditPage } from "@/lib/ownership";
import { getCapabilitiesForUser } from "@/server/queries";
import { getAllSubmissions, getForm, getFormFields } from "@/server/queries/forms";
import { getPageById } from "@/server/queries";

/** CSV field escaping (RFC 4180) + formula-injection guard: a value whose
 * first character could start a spreadsheet formula (=, +, -, @, tab, CR)
 * gets a leading apostrophe so Excel/LibreOffice treat it as text. */
function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  if (/[",\r\n]/.test(v)) v = `"${v.replace(/"/g, '""')}"`;
  return v;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const formId = Number(id);
  if (!Number.isInteger(formId) || formId <= 0) {
    return NextResponse.json({ error: "Invalid form" }, { status: 400 });
  }
  const form = await getForm(formId);
  if (!form) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const page = await getPageById(form.pageId);
  if (!page) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const { caps } = await getCapabilitiesForUser(session.userId);
  if (!canEditPage(caps, session, page)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [fields, submissions] = await Promise.all([
    getFormFields(formId),
    getAllSubmissions(formId),
  ]);

  const parse = (raw: string): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };
  const cellFor = (fieldId: number, data: Record<string, unknown>): string => {
    const value = data[String(fieldId)];
    if (value == null || value === "") return "";
    if (Array.isArray(value)) return value.join("; ");
    return String(value);
  };

  const header = ["Submitted at", "Visitor", ...fields.map((f) => f.label)];
  const rows = submissions.map((s) => {
    const data = parse(s.data);
    return [
      s.createdAt,
      s.visitorHash,
      ...fields.map((f) => cellFor(f.id, data)),
    ];
  });

  const csv = [header, ...rows]
    .map((row) => row.map((cell) => csvCell(String(cell ?? ""))).join(","))
    .join("\r\n");

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="form-${formId}-submissions.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
