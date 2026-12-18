import { LANDING_SECTIONS, type LandingSection } from "@/lib/landing/audiences";

/**
 * Шапка блока лендинга. Номер берётся из порядка блоков в ТЗ, а не пишется
 * руками: вставят блок в середину — нумерация сойдётся сама.
 */
export function SectionHead({
  section,
  title,
  lead,
}: {
  section: LandingSection;
  title: string;
  lead?: string;
}) {
  const index = LANDING_SECTIONS.indexOf(section) + 1;
  return (
    <header className="mb-8 max-w-3xl">
      <div className="num text-[11px] uppercase tracking-[0.3em] text-muted mb-2">
        {String(index).padStart(2, "0")}
      </div>
      <h2 className="text-[28px] md:text-[40px] font-bold tracking-[-0.03em]">
        {title}
      </h2>
      {lead && (
        <p className="text-muted mt-3 text-[15px] md:text-[17px] font-light">
          {lead}
        </p>
      )}
    </header>
  );
}
