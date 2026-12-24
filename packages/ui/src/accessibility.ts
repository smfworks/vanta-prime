export function announcement(state?: string) {
  switch (state) {
    case "running": return "Response started.";
    case "waiting": return "Waiting for approval.";
    case "completed": return "Response complete.";
    case "cancelled": return "Response stopped.";
    case "failed": return "Response failed.";
    case "reconnecting": return "Reconnecting.";
    case "online": return "Connection restored.";
    case "offline": return "Connection lost.";
    default: return "";
  }
}
