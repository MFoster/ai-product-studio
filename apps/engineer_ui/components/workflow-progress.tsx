const stages = ["brief", "design", "review", "print-validation", "release"];

export function WorkflowProgress({
  stage,
  completedStages = [],
}: {
  stage: string;
  completedStages?: string[];
}) {
  const position = stages.indexOf(stage);
  return (
    <>
      {position >= 0 ? (
        <div className="workflow-stage-position">
          <label htmlFor="workflow-stage-bar">
            Stage {position + 1} of {stages.length}: {stage}
          </label>
          <progress
            id="workflow-stage-bar"
            className="workflow-stage-bar"
            max={stages.length - 1}
            value={position}
            aria-label="Recorded workflow stage position"
            aria-valuetext={`${stage}, stage ${position + 1} of ${stages.length}`}
          />
        </div>
      ) : (
        <p role="status">
          Workflow position is unknown; no stage progress is claimed.
        </p>
      )}
      <ol aria-label="Five workflow stages">
        {stages.map((item) => {
          const status =
            item === stage
              ? "current"
              : completedStages.includes(item)
                ? "recorded"
                : "upcoming";
          return (
            <li
              key={item}
              data-status={status}
              aria-current={status === "current" ? "step" : undefined}
            >
              <strong>{item}</strong>
              <span>
                {status === "recorded"
                  ? "Recorded transition"
                  : status === "current"
                    ? "Current stage"
                    : "Not recorded"}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
