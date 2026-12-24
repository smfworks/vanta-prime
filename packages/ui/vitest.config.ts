import workspace from "../../vitest.config.js";

// Reuse workspace aliases when Vitest runs from the UI package directory.
export default { resolve: workspace.resolve };
