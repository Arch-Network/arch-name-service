import type { ReactNode } from "react";
import { ANS_BUILD } from "../lib/build-stamp";

type StatusNoticeProps = {
  tone: "error" | "warning" | "success" | "info";
  title: string;
  message?: string;
  metadata?: ReactNode;
  detail?: string;
  /** When set, controls whether technical details start expanded. Defaults to open for errors. */
  detailOpen?: boolean;
  action?: ReactNode;
};

export function StatusNotice({
  tone,
  title,
  message,
  metadata,
  detail,
  detailOpen,
  action,
}: StatusNoticeProps) {
  const openDetail = detailOpen ?? tone === "error";
  return (
    <div
      className={`notice notice-${tone}`}
      role={tone === "error" ? "alert" : "status"}
      aria-live={tone === "error" ? "assertive" : "polite"}
    >
      <span className={`status-dot status-dot-${tone}`} aria-hidden="true" />
      <div className="notice-body">
        <p className="notice-title">{title}</p>
        {message ? <p className="notice-message">{message}</p> : null}
        {metadata ? <div className="notice-meta mono">{metadata}</div> : null}
        {detail ? (
          <details className="notice-detail" open={openDetail}>
            <summary>Technical details</summary>
            <code>{detail}</code>
            <code>build {ANS_BUILD}</code>
          </details>
        ) : null}
        {action ? <div className="notice-action">{action}</div> : null}
      </div>
    </div>
  );
}
