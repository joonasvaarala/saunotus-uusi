// Jaettu kuukausi-/kirjanpitoraportin PDF-piirto (KOO-44). Toteutus on report-pdf/render.ts (hallinnan PDF);
// monthly-report-dispatch käyttää samaa piirtoa tämän jaetun moduulin kautta.
export { buildReportPdf, REPORT_PDF_TEXTS, san } from "../report-pdf/render.ts";
