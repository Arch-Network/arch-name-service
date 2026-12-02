import { CopyValue } from "./CopyValue";
import { ExplorerLink } from "./ExplorerLink";
import type { ProfileRecordRow } from "../lib/records";

function SummaryArchValue({ row }: { row: ProfileRecordRow | undefined }) {
  if (!row?.currentDisplay) {
    return <span className="record-empty">Not set</span>;
  }
  return (
    <span className="hig-kv-value">
      <ExplorerLink
        kind="account"
        value={row.currentDisplay}
        truncate={{ head: 10, tail: 8 }}
        className="record-value-link mono"
      />
      <CopyValue value={row.currentDisplay} />
    </span>
  );
}

export function ResolutionSummary({ rows }: { rows: ProfileRecordRow[] }) {
  const arch = rows.find((row) => row.kind === "arch-owner");
  const primary = rows.find((row) => row.kind === "primary");
  const highlights = rows.filter(
    (row) => row.published && !["arch-owner", "primary"].includes(row.kind),
  );
  const publishedCount = rows.filter(
    (row) => row.published && row.kind !== "primary",
  ).length;

  return (
    <section className="hig-section">
      <div className="hig-section-header">
        <h2 className="hig-section-title">Resolution Overview</h2>
        <span className="hig-section-meta mono">{publishedCount} published</span>
      </div>
      <div className="hig-group">
        <div className="hig-kv-row">
          <span className="hig-kv-label">Arch destination</span>
          <SummaryArchValue row={arch} />
        </div>
        <div className="hig-kv-row">
          <span className="hig-kv-label">Primary status</span>
          <span className="hig-kv-value">
            <span className={primary?.published ? "hig-kv-text" : "record-empty"}>
              {primary?.currentDisplay ?? "Not set as primary"}
            </span>
          </span>
        </div>
        <div className="hig-kv-row">
          <span className="hig-kv-label">Published records</span>
          <span className="hig-kv-value">
            {highlights.length > 0 ? (
              <span className="hig-kv-text">
                {highlights.map((row) => row.label).join(" · ")}
              </span>
            ) : (
              <span className="record-empty">None yet</span>
            )}
          </span>
        </div>
      </div>
    </section>
  );
}
