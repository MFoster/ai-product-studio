"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { WorkflowReadiness, WorkflowRequest } from "@/lib/workflow-server";

export function WorkflowActions({
  productId,
  version,
  readiness: initial,
}: {
  productId: string;
  version?: string;
  readiness: WorkflowReadiness;
}) {
  const router = useRouter();
  const [local, setLocal] = useState({
    origin: initial.stateToken,
    data: initial,
  });
  const readiness = local.origin === initial.stateToken ? local.data : initial;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const current = readiness.state.current_stage;
  const blocked = readiness.requirements.some(
    (requirement) =>
      requirement.status === "unmet" && requirement.id !== "approval",
  );
  const disabledReason = !readiness.writable
    ? "This studio is read-only (APS_UI_READ_ONLY=1)."
    : readiness.binding === "unbound"
      ? "Legacy workflow is version-unbound. Select a version through APS before recording new evidence."
      : !version || readiness.version !== version
        ? "The latest design is not the active workflow version. Select it through APS before making changes."
        : "";
  const unavailable = pending || !!disabledReason;
  async function submit(
    event: FormEvent<HTMLFormElement>,
    action: WorkflowRequest["action"],
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const value = (key: string) => String(values.get(key) ?? "").trim();
    setPending(true);
    setError("");
    setSuccess("");
    try {
      const response = await fetch("/api/workflow", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId,
          version,
          expectedState: readiness.stateToken,
          action,
          note: value("note"),
          ...(action === "print-result"
            ? { evidence: value("evidence"), status: value("status") }
            : { approval: value("approval") }),
          ...(action === "release"
            ? {
                releaseVersion: value("releaseVersion"),
                confirm: values.get("confirm") === "on",
              }
            : {}),
        }),
      });
      const result = await response.json();
      if (result.readiness)
        setLocal({ origin: initial.stateToken, data: result.readiness });
      if (!response.ok)
        throw new Error(result.error ?? "Workflow operation failed.");
      setSuccess(
        action === "release"
          ? `Immutable release created: ${result.release}`
          : action === "print-result"
            ? `Physical print recorded: ${value("status")}.`
            : `Advanced to ${result.readiness.state.current_stage}.`,
      );
      form.reset();
      router.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Workflow operation failed.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className="panel workflow-actions"
      id="workflow-actions"
      aria-label="Workflow actions"
      aria-busy={pending}
    >
      <div className="section-heading">
        <h2>Version-bound workflow actions</h2>
        <span>{readiness.version ?? "Unbound"}</span>
      </div>
      {disabledReason && <p role="status">{disabledReason}</p>}
      {(readiness.binding === "unbound" || version !== readiness.version) && (
        <p>
          Start a fresh version state with{" "}
          <code>
            aps workflow select-version{" "}
            {`product-line/${productId.split("/")[0]}/variant/${productId.split("/")[1]}/${productId.split("/")[2]}`}{" "}
            {version ?? "VERSION"}
          </code>
          . Use <code>--bind-legacy --approval REF</code> only when explicitly
          mapping reviewed legacy records.
        </p>
      )}
      {error && (
        <div role="alert" className="inline-error">
          {error}{" "}
          <button type="button" onClick={() => router.refresh()}>
            Refresh current state
          </button>
        </div>
      )}
      {success && <p role="status">{success}</p>}
      <div className="workflow-form-grid">
        <form
          aria-label="Advance workflow"
          onSubmit={(event) => submit(event, "advance")}
        >
          <h3>Advance one stage</h3>
          <p>
            {readiness.nextStage && readiness.nextStage !== "release"
              ? `Next: ${readiness.nextStage}`
              : "Release requires immutable release creation below."}
          </p>
          <fieldset
            disabled={
              unavailable ||
              blocked ||
              !readiness.nextStage ||
              readiness.nextStage === "release"
            }
          >
            <label>
              Advancement note
              <textarea name="note" maxLength={4000} />
            </label>
            <label>
              Advancement approval reference
              <input
                name="approval"
                maxLength={4000}
                required={readiness.requirements.some(
                  (requirement) => requirement.id === "approval",
                )}
              />
            </label>
            <button className="primary-button" type="submit">
              Advance to {readiness.nextStage ?? "next stage"}
            </button>
          </fieldset>
          {blocked && (
            <p>
              Resolve the unmet requirements above before advancing. Approval is
              supplied in this form.
            </p>
          )}
        </form>
        <form
          aria-label="Record physical print"
          onSubmit={(event) => submit(event, "print-result")}
        >
          <h3>Record physical print evidence</h3>
          <p>A coupon result does not qualify the full product.</p>
          <fieldset disabled={unavailable || current !== "print-validation"}>
            <label>
              Print result
              <select name="status" required defaultValue="">
                <option value="" disabled>
                  Select a print result
                </option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
              </select>
            </label>
            <label>
              Physical evidence reference
              <input
                name="evidence"
                required
                maxLength={4000}
                placeholder="A measured full-assembly print record"
              />
            </label>
            <button className="primary-button" type="submit">
              Record print result
            </button>
          </fieldset>
          {current !== "print-validation" && (
            <p>Available only at the print-validation stage.</p>
          )}
        </form>
        <form
          aria-label="Create immutable release"
          onSubmit={(event) => submit(event, "release")}
        >
          <h3>Create immutable release</h3>
          <fieldset
            disabled={
              unavailable || blocked || readiness.nextStage !== "release"
            }
          >
            <label>
              Release identifier
              <input
                name="releaseVersion"
                required
                pattern={"[a-zA-Z0-9][a-zA-Z0-9._\\-]*"}
                maxLength={100}
              />
            </label>
            <label>
              Release approval reference
              <input name="approval" required maxLength={4000} />
            </label>
            <label>
              Release notes
              <textarea name="note" maxLength={4000} />
            </label>
            <label className="confirmation">
              <input type="checkbox" name="confirm" required />I confirm
              creation of an immutable release; existing releases will not be
              overwritten.
            </label>
            <button className="primary-button" type="submit">
              Create immutable release
            </button>
          </fieldset>
          {(blocked || readiness.nextStage !== "release") && (
            <p>
              Requires print-validation, passed full-product physical evidence,
              current-version packages, and all release gates.
            </p>
          )}
        </form>
      </div>
    </section>
  );
}
