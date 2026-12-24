import { highlight } from "../../chatBlocks.js";
export default function Highlighted({ language, code }: { language: string; code: string }) {
  return highlight(language, code).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <span
        key={i}
        className={
          part.startsWith("-")
            ? "line-through"
            : part.startsWith("+")
              ? "underline font-bold"
              : "font-semibold text-vp-electric"
        }
      >
        {part}
      </span>
    )
  );
}
