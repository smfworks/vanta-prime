export function bundleName(slug: string, yaml = false) {
  return slug + ".vanta-bot." + (yaml ? "yaml" : "json");
}
export function download(name: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
