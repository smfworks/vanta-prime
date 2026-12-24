import { BotResourceLink } from "../bots/BotResourceLink.js";
import { useState, type FormEvent } from "react";
import {
  POLICY_TEST_ACTIONS,
  describeVerdict,
  policyTestParams,
  type PolicyOutcome,
  type PolicyVerdict,
} from "../../policyTest.js";
import { capabilityHref } from "../../router.js";
import type { SettingsShape } from "../../types.js";
import { Badge, Button } from "../primitives.js";
import { Select } from "../ui/Select.js";

const OPTIONS = POLICY_TEST_ACTIONS.map(({ id, label }) => ({ value: id, label }));

/** Asks the gateway what it would do. The action itself never runs. */
export function PolicyTester({
  settings,
  onTest,
}: {
  settings: SettingsShape;
  onTest: (params: Record<string, unknown>) => Promise<PolicyVerdict>;
}) {
  const [action, setAction] = useState(POLICY_TEST_ACTIONS[0]!);
  const [value, setValue] = useState(action.arg?.sample ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ outcome: PolicyOutcome; settings: SettingsShape } | null>(
    null
  );
  // An answer about older settings could mislead, so it disappears when they change.
  const outcome = result?.settings === settings ? result.outcome : null;

  function reset(): void {
    setResult(null);
    setError("");
  }

  async function test(event: FormEvent): Promise<void> {
    event.preventDefault();
    reset();
    setBusy(true);
    try {
      const verdict = await onTest(policyTestParams(action, value));
      setResult({ outcome: describeVerdict(verdict, action), settings });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "The policy could not be tested.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="policy-test"
      aria-labelledby="policy-test-title"
      className="rounded-[10px] border border-vp-border p-4"
    >
      <h3 id="policy-test-title" className="text-sm font-semibold text-vp-text">
        Test this policy
      </h3>
      <BotResourceLink section="studio" />
      <p className="mt-1 text-xs leading-5 text-vp-muted">
        See what would happen if the agent tried something now. Nothing runs, though the check can
        appear in the audit log.
      </p>
      <form
        onSubmit={(event) => void test(event)}
        className="mt-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]"
      >
        <Select
          label="Action to test"
          value={action.id}
          options={OPTIONS}
          disabled={busy}
          onChange={(id) => {
            const next = POLICY_TEST_ACTIONS.find((item) => item.id === id);
            if (!next) return;
            setAction(next);
            setValue(next.arg?.sample ?? "");
            reset();
          }}
        />
        {action.arg ? (
          <label className="min-w-0">
            <span className="mb-1 block text-xs font-medium text-vp-muted">{action.arg.label}</span>
            <input
              value={value}
              disabled={busy}
              onChange={(event) => {
                setValue(event.target.value);
                reset();
              }}
              className="vp-control h-10 w-full rounded-md px-3 font-mono text-sm"
            />
          </label>
        ) : (
          <span className="hidden sm:block" />
        )}
        <Button type="submit" variant="primary" className="h-10" disabled={busy}>
          {busy ? "Testing…" : "Test"}
        </Button>
      </form>
      <div role="status">
        {error ? <p className="mt-3 text-sm text-vp-block">{error}</p> : null}
        {outcome ? (
          <p data-policy-outcome className="mt-3 text-sm break-words">
            <Badge tone={outcome.tone}>{outcome.title}</Badge> {outcome.detail}{" "}
            {outcome.capability ? (
              <a
                href={capabilityHref(outcome.capability)}
                className="text-vp-electric underline"
              >
                Show this permission
              </a>
            ) : null}
          </p>
        ) : null}
      </div>
    </section>
  );
}
