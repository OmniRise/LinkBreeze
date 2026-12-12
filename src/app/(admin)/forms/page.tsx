import Link from "next/link";
import {
  getAllPages,
  getDefaultPage,
  getSectionsByPage,
  getSetting,
} from "@/server/queries";
import { getFormsForPageWithFields } from "@/server/queries/forms";
import { getSubmissionCount, getUnreadSubmissionCount } from "@/server/queries/forms";
import { FormsManager } from "./forms-manager";

export const dynamic = "force-dynamic";

export default async function FormsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: pageParam } = await searchParams;

  const [allPages, defaultPage] = await Promise.all([
    getAllPages(),
    getDefaultPage(),
  ]);
  let activePage = defaultPage;
  if (pageParam) {
    const found = allPages.find((p) => p.id === Number(pageParam));
    if (found) activePage = found;
  }

  const [sections, formsWithFields] = await Promise.all([
    getSectionsByPage(activePage.id),
    getFormsForPageWithFields(activePage.id),
  ]);
  const forms = await Promise.all(
    formsWithFields.map(async ({ form, fields }) => {
      const viewed = await getSetting(`form_viewed_${form.id}`);
      const unread = await getUnreadSubmissionCount(form.id, viewed);
      return {
        ...form,
        fieldCount: fields.length,
        submissionCount: await getSubmissionCount(form.id),
        unread,
      };
    }),
  );

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <FormsManager
        forms={forms}
        pageId={activePage.id}
        pageSlug={activePage.slug}
        sections={sections.map((s) => ({ id: s.id, title: s.title }))}
      />
      <p className="mt-4 text-center text-xs text-muted-foreground">
        Public forms live at{" "}
        <Link
          href={`/${activePage.slug}`}
          className="underline underline-offset-2"
          prefetch={false}
        >
          /{activePage.slug}
        </Link>
      </p>
    </div>
  );
}
