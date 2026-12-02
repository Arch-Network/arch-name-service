import { useEffect, useRef, useState } from "react";
import { CopyValue } from "./CopyValue";
import { ExplorerLink } from "./ExplorerLink";
import { RecordIcon } from "./RecordIcon";
import {
  nextOpenEditor,
  validateDraft,
  type ProfileRecordRow,
  type RecordGroupId,
} from "../lib/records";

type RecordGroup = {
  id: RecordGroupId;
  title: string;
  description: string;
  collapsible: boolean;
  publishedCount: number;
  rows: ProfileRecordRow[];
};

type ProfileRecordsProps = {
  groups: RecordGroup[];
  drafts: Record<string, string>;
  busy: boolean;
  busyAction: string | null;
  ready: boolean;
  onDraftChange: (id: string, value: string) => void;
  onSave: (row: ProfileRecordRow) => void;
  onSetPrimary: () => void;
  onClearPrimary: () => void;
  onUseConnectedWallet: (row: ProfileRecordRow) => void;
};

function RecordValue({ row }: { row: ProfileRecordRow }) {
  if (!row.currentDisplay) {
    return <span className="record-empty">Not set</span>;
  }
  if (row.kind === "arch-owner") {
    return (
      <ExplorerLink
        kind="account"
        value={row.currentDisplay}
        truncate={{ head: 10, tail: 8 }}
        className="record-value-link mono"
      />
    );
  }
  return (
    <span className="record-current mono" title={row.currentDisplay}>
      {row.currentDisplay}
    </span>
  );
}

function RecordEditor({
  row,
  draft,
  busy,
  ready,
  onDraftChange,
  onCancel,
  onSave,
}: {
  row: ProfileRecordRow;
  draft: string;
  busy: boolean;
  ready: boolean;
  onDraftChange: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const validation = draft.trim() ? validateDraft(row, draft) : null;
  const invalid = Boolean(validation);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div className="record-editor">
      <label className="sr-only" htmlFor={`record-${row.id}`}>
        {row.label} value
      </label>
      <div className="record-editor-line">
        <input
          ref={inputRef}
          id={`record-${row.id}`}
          className="input mono"
          placeholder={row.placeholder}
          value={draft}
          disabled={busy}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
            if (event.key === "Enter" && !busy && ready && draft.trim() && !invalid) {
              event.preventDefault();
              onSave();
            }
          }}
          autoComplete="off"
          aria-invalid={invalid}
          aria-describedby={`record-${row.id}-help`}
        />
        <div className="record-editor-actions">
          <button type="button" className="btn btn-secondary btn-small" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={busy || !ready || !draft.trim() || invalid}
            onClick={onSave}
          >
            Save
          </button>
        </div>
      </div>
      <p
        id={`record-${row.id}-help`}
        className={`field-help${invalid ? " record-validation" : ""}`}
      >
        {validation ?? row.description}
      </p>
    </div>
  );
}

function RecordRow({
  row,
  draft,
  open,
  busy,
  saving,
  ready,
  onToggle,
  onDraftChange,
  onSave,
  onSetPrimary,
  onClearPrimary,
  onUseConnectedWallet,
}: {
  row: ProfileRecordRow;
  draft: string;
  open: boolean;
  busy: boolean;
  saving: boolean;
  ready: boolean;
  onToggle: () => void;
  onDraftChange: (value: string) => void;
  onSave: () => void;
  onSetPrimary: () => void;
  onClearPrimary: () => void;
  onUseConnectedWallet: () => void;
}) {
  const editable = row.kind === "bitcoin-taproot" || row.kind === "text";
  const primarySet = row.kind === "primary" && row.published;

  return (
    <div className={`profile-record${open ? " profile-record-open" : ""}`}>
      <div className="profile-record-main">
        <div className="profile-record-label-col">
          <RecordIcon recordId={row.textKey ?? row.id} compact />
          <div className="profile-record-label-stack">
            <span className="profile-record-name">
              {row.label}
              {saving ? (
                <span className="record-status-text is-saving">Saving…</span>
              ) : null}
            </span>
          </div>
        </div>

        <div className="profile-record-value-col">
          <RecordValue row={row} />
          {row.currentDisplay && row.kind !== "primary" ? (
            <CopyValue value={row.currentDisplay} />
          ) : null}
        </div>

        <div className="profile-record-action-col">
          {editable ? (
            <button
              type="button"
              className="inline-action-btn"
              onClick={onToggle}
              aria-expanded={open}
              aria-controls={`record-editor-${row.id}`}
              disabled={busy || !row.writable}
            >
              {open ? "Done" : row.published ? "Edit" : "Add"}
            </button>
          ) : null}
          {row.kind === "arch-owner" ? (
            <button
              type="button"
              className="inline-action-btn"
              disabled={busy || !ready || !row.writable}
              onClick={onUseConnectedWallet}
            >
              Use wallet
            </button>
          ) : null}
          {row.kind === "primary" ? (
            <div className="primary-inline-actions">
              <button
                type="button"
                className="inline-action-btn"
                disabled={busy || !ready || primarySet}
                onClick={onSetPrimary}
              >
                Set primary
              </button>
              {primarySet ? (
                <button
                  type="button"
                  className="inline-action-btn is-muted"
                  disabled={busy || !ready}
                  onClick={onClearPrimary}
                >
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {open ? (
        <div id={`record-editor-${row.id}`}>
          <RecordEditor
            row={row}
            draft={draft}
            busy={busy}
            ready={ready}
            onDraftChange={onDraftChange}
            onCancel={onToggle}
            onSave={onSave}
          />
        </div>
      ) : null}
    </div>
  );
}

export function ProfileRecords({
  groups,
  drafts,
  busy,
  busyAction,
  ready,
  onDraftChange,
  onSave,
  onSetPrimary,
  onClearPrimary,
  onUseConnectedWallet,
}: ProfileRecordsProps) {
  const [openRowId, setOpenRowId] = useState<string | null>(null);

  return (
    <div className="profile-record-sections">
      {groups.map((group) => (
        <section key={group.id} className="hig-section">
          <div className="hig-section-header">
            <h3 className="hig-section-title">{group.title}</h3>
            <span className="hig-section-meta mono">
              {group.publishedCount} of {group.rows.length} set
            </span>
          </div>
          <div className="hig-group">
            {group.rows.map((row) => (
              <RecordRow
                key={row.id}
                row={row}
                draft={drafts[row.id] ?? ""}
                open={openRowId === row.id}
                busy={busy}
                saving={Boolean(
                  busyAction &&
                    (busyAction.includes(row.label) ||
                      (row.kind === "arch-owner" && busyAction.includes("Arch wallet")) ||
                      (row.kind === "primary" && busyAction.toLowerCase().includes("primary"))),
                )}
                ready={ready}
                onToggle={() => setOpenRowId((current) => nextOpenEditor(current, row.id))}
                onDraftChange={(value) => onDraftChange(row.id, value)}
                onSave={() => onSave(row)}
                onSetPrimary={onSetPrimary}
                onClearPrimary={onClearPrimary}
                onUseConnectedWallet={() => onUseConnectedWallet(row)}
              />
            ))}
          </div>
          <p className="hig-section-caption">{group.description}</p>
        </section>
      ))}
    </div>
  );
}
