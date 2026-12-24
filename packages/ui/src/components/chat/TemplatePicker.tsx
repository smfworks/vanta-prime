import { templates } from "../../promptTemplates.js";
export function TemplatePicker({ insert }: { insert: (s: string) => void }) {
  return (
    <details>
      <summary className="cursor-pointer">Templates</summary>
      {templates.map((t) => (
        <button className="block p-1" type="button" key={t} onClick={() => insert(t + ": ")}>
          {t}
        </button>
      ))}
    </details>
  );
}
