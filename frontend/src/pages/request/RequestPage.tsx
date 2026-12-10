import { ArrowLeft, FileText } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { PageHeader } from "../../components/PageHeader";
import { RequestView } from "../../features/requests/RequestView";
import { useRequestDetail } from "../../features/requests/useRequestDetail";

/** Full-page request (/requests/:requestId) — same body as the drawer; shareable and printable. */
export default function RequestPage() {
  const { requestId = "" } = useParams();
  const ctl = useRequestDetail(requestId || null);
  const d = ctl.detail;
  return (
    <div className="mx-auto max-w-5xl" data-testid="request-page">
      <PageHeader
        eyebrow={requestId}
        icon={<FileText size={18} />}
        title={d?.title ?? "Transfer request"}
        why={d ? `${d.product_name || d.sku} · ${d.franchise} · ${d.source_location} → ${d.dest_location}. Every approval, question and SAP step for this transfer, live.` : "Every approval, question and SAP step for one transfer, live."}
        meta={ctl.meta}
        actions={
          <Link to="/board" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card/60 px-3 py-1.5 text-ui-xs font-semibold hover:bg-accent" data-testid="back-to-board">
            <ArrowLeft size={13} /> Board
          </Link>
        }
      />
      <RequestView ctl={ctl} variant="page" />
    </div>
  );
}
