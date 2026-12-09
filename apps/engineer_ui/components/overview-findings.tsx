import type { OverviewFinding } from "../lib/overview-findings";

export function OverviewFindings({ items }: { items: OverviewFinding[] }) {
  if (!items.length) return null;
  const render = (item: OverviewFinding) => (
    <li key={`${item.path}:${item.message}`}>
      <strong>{item.severity === "error" ? "Error" : "Warning"}:</strong>{" "}
      {item.message} <a href={item.href}>{item.action}</a>
    </li>
  );
  return (
    <section
      className="panel overview-findings"
      aria-label="Prioritized product findings"
    >
      <div className="section-heading">
        <h2>Design and inventory actions</h2>
        <span>{items.length} findings</span>
      </div>
      <ul>{items.slice(0, 4).map(render)}</ul>
      {items.length > 4 && (
        <details>
          <summary>Additional findings ({items.length - 4})</summary>
          <ul>{items.slice(4).map(render)}</ul>
        </details>
      )}
    </section>
  );
}
