export function SkipLink() {
  return (
    <a
      href="#workspace"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-vp-elevated focus:p-3"
      onClick={(event) => {
        event.preventDefault();
        document.getElementById("workspace")?.focus();
      }}
    >
      Skip to workspace
    </a>
  );
}
