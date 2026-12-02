import { CopyValue } from "./CopyValue";
import { RecordIcon } from "./RecordIcon";

type ReadOnlyRecord = {
  id: string;
  label: string;
  value: string;
};

const GROUPS: ReadonlyArray<{
  id: string;
  title: string;
  keys: readonly string[];
}> = [
  {
    id: "payments",
    title: "Payments",
    keys: ["bitcoin-taproot", "eth", "ltc", "doge", "bsc", "inj"],
  },
  {
    id: "web",
    title: "Web & content",
    keys: ["url", "ipfs", "arwv", "ipns", "shdw", "point"],
  },
  { id: "profile", title: "Profile", keys: ["email", "pic"] },
  {
    id: "social",
    title: "Social",
    keys: ["discord", "github", "reddit", "twitter", "telegram"],
  },
];

export function ReadOnlyRecordGroups({
  records,
  flat = false,
}: {
  records: ReadOnlyRecord[];
  /** When true, renders flat hairline rows directly without outer group headings (for embedding inside an existing hig-group). */
  flat?: boolean;
}) {
  if (flat) {
    return (
      <ul className="hig-kv-list">
        {records.map((row) => (
          <li key={row.id} className="hig-kv-row">
            <span className="hig-kv-label hig-kv-label-with-icon">
              <RecordIcon recordId={row.id} compact />
              <span>{row.label}</span>
            </span>
            <span className="hig-kv-value">
              <span className="mono hig-kv-text" title={row.value}>
                {row.value}
              </span>
              <CopyValue value={row.value} />
            </span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div className="readonly-record-groups">
      {GROUPS.map((group) => {
        const rows = records.filter((record) => group.keys.includes(record.id));
        if (rows.length === 0) return null;
        return (
          <div key={group.id} className="readonly-record-section">
            <h4 className="hig-section-title">{group.title}</h4>
            <ul className="hig-group hig-kv-list">
              {rows.map((row) => (
                <li key={row.id} className="hig-kv-row">
                  <span className="hig-kv-label hig-kv-label-with-icon">
                    <RecordIcon recordId={row.id} compact />
                    <span>{row.label}</span>
                  </span>
                  <span className="hig-kv-value">
                    <span className="mono hig-kv-text" title={row.value}>
                      {row.value}
                    </span>
                    <CopyValue value={row.value} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
