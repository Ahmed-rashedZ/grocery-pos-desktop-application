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

  async function runExport() {
    if (disabled || exporting) return;
    setExporting(true);
    try {
      await onExport("xlsx");
    } finally {
      setExporting(false);
    }
  }

  return (
    <button
      type="button"
      className="exp-trigger"
      disabled={disabled || exporting}
      onClick={runExport}
      title="تصدير البيانات الكاملة المطابقة للفلتر إلى ملف Excel (.xlsx)"
    >
      <FileSpreadsheet size={16} />
      <span>{exporting ? "جاري التصدير..." : label}</span>
    </button>
  );
}
