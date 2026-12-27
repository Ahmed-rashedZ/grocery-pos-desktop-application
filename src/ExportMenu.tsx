import { useState } from "react";
import { FileSpreadsheet } from "lucide-react";
import type { ExportFormat } from "./utils/exportData";

type Props = {
  disabled?: boolean;
  onExport: (format: ExportFormat) => Promise<void> | void;
  label?: string;
};

export default function ExportMenu({
  disabled = false,
  onExport,
  label = "تصدير Excel",
}: Props) {
  const [exporting, setExporting] = useState(false);

  async function runExport(format: ExportFormat) {
    if (disabled || exporting) return;
    setExporting(true);
    try {
      await onExport(format);
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
    <button
      type="button"
      className="exp-trigger"
      disabled={disabled || exporting}
      onClick={() => runExport("xlsx")}
      title="تصدير البيانات الكاملة المطابقة للفلتر إلى ملف Excel (.xlsx)"
    >
      <FileSpreadsheet size={16} />
      <span>{exporting ? "جاري التصدير..." : label}</span>
    </button>
    <button type="button" className="exp-trigger" disabled={disabled || exporting}
      onClick={() => runExport("csv")} title="تصدير كامل نتائج الفلتر بصيغة CSV">CSV</button>
    </>
  );
}
